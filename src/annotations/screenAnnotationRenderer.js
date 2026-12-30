import { followedOf } from '../data/followed.js';
import {
  getOverlayPaintRect,
  setAnnotationCalloutRects,
} from '../overlays/worldOverlay.js';
import {
  DETECTION_THEME_MAP,
  WORLD_OVERLAY_STYLE,
  onOverlayLook,
  nativeCardPlateForTheme,
  resolveOverlayThemeKey,
} from '../overlays/worldOverlayTokens.js';
import {
  getActiveTrackedReadoutId,
  TRACKED_OVERLAY_SOURCE_ID,
} from '../data/trackedReadout.js';
import { isTrackingClickGesture } from '../data/trackingClickGesture.js';
import { inputFor } from '../input/dispatcher.js';
import { t } from '../i18n/index.js';
import { nextTick } from 'vue';
import { useScreenAnnotationsStore } from '../ui/stores/screenAnnotations.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { reachPlace, reachView } from '../ui/reachText.js';
import { heightsOf } from '../queries/heights.js';
import { isUpdateFrame } from '../renderGovernor.js';
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { viewPlanes } from '../geo/frustum.js';
import { distance, dot, hypot2 } from '../geo/vector.js';
import {
  canvasOf as sceneCanvasOf,
  findCamera,
  findFrame,
  findGlobe,
  findQuery,
} from '../render/rendererOf.js';
import { ANNOTATION_CASING_CSS, MARK_COLOR_CSS } from './annotationPalette.js';

import { bubbleLines, bubblePath, placeBubble } from './speechBubble.js';

/** A label whose detailed outline could not be resolved. */
function outlineUnavailableLabel(label) {
  return t('{label} · Detailed outline unavailable', { label: label || '' });
}

/**
 * Screen-space annotation renderer.
 *
 * Same world-anchored data model as the world-space renderer, but drawn as an
 * SVG overlay that is RE-PROJECTED every frame from the world coordinates via
 * `SceneTransforms.worldToWindowCoordinates`. That gives the best of both:
 *
 *   - World-anchored, so marks PERSIST and track as the camera moves/orbits
 *     (unlike a frame-bound pixel overlay that has to clear on camera motion).
 *   - SVG-rendered, so we get the hand-drawn explainer look — sketchy strokes,
 *     pulsing rings, draw-on arrows, and glassy callout cards with leader
 *     lines — that native Cesium primitives can't express as nicely.
 *
 * Marks behind the globe horizon are culled with an EllipsoidalOccluder, and
 * anything that projects off-screen / behind the camera is hidden.
 *
 * The board is presented to the screen annotations store, whose view renders
 * the SVG overlay; each mark's parts are plain attribute records here, and the
 * view hands back the elements this measures (callout text and mark groups).
 *
 * Screen-renderer contract (update is used by the hybrid outline-upgrade path):
 *   add(anno) / update(anno) / remove(anno) / sync(map) / destroy()
 */

// Keys each mark, so a mark re-added while its predecessor fades out never
// reuses the fading one's elements.
let marks = 0;

// Altitude-scaled marker geometry. Zoomed in (≤ NEAR_H) reticles are full-size; pulling
// back shrinks them toward compact recon dots (MIN floor) so many world-anchored marks no
// longer collapse into an overlapping blob when their anchors project close together.
const MARK_SCALE_NEAR_H = 800; // m: at/below this, full-size reticles
const MARK_SCALE_FAR_H = 6000; // m: at/above this, minimum size
const MARK_SCALE_MIN = 0.55; // floor so dots stay legible
const RING_INNER_R = 9;
const SELECT_HALO_R = 6;
const DOT_R = 3.2;
const LABEL_DOT_R = 3.2;
const CALLOUT_COLLISION_PAD_PX = 4;
const CALLOUT_HIT_PAD_PX = 2;

function readThemeVars() {
  const styleName =
    typeof document !== 'undefined'
      ? document.documentElement?.dataset?.gevStyle
      : null;
  const key = resolveOverlayThemeKey(styleName);
  const plate = nativeCardPlateForTheme(key);
  const plateSelected = plate.replace(/[\d.]+\)$/, '0.94)');
  // Frozen: boards share it by reference and compare it by identity.
  if (key === 'noir') {
    return Object.freeze({
      '--gev-anno-plate': plate,
      '--gev-anno-plate-selected': plateSelected,
      '--gev-anno-border': 'rgba(220, 220, 226, 0.2)',
      '--gev-anno-text': 'rgba(232, 232, 236, 0.96)',
    });
  }
  const theme = DETECTION_THEME_MAP[key] || DETECTION_THEME_MAP._default;
  const border = theme?.cardBorder || WORLD_OVERLAY_STYLE.border;
  const text = theme?.label || WORLD_OVERLAY_STYLE.title;
  return Object.freeze({
    '--gev-anno-plate': plate,
    '--gev-anno-plate-selected': plateSelected,
    '--gev-anno-border': border,
    '--gev-anno-text': text,
  });
}

function markScale(h) {
  if (!(h > MARK_SCALE_NEAR_H)) return 1;
  if (h >= MARK_SCALE_FAR_H) return MARK_SCALE_MIN;
  const t = (h - MARK_SCALE_NEAR_H) / (MARK_SCALE_FAR_H - MARK_SCALE_NEAR_H);
  return 1 - t * (1 - MARK_SCALE_MIN);
}

export function createScreenAnnotationRenderer(
  viewer,
  {
    overlayPaintRect = getOverlayPaintRect,
    activeTrackedReadoutId = getActiveTrackedReadoutId,
    store = useScreenAnnotationsStore(applicationPinia()),
    onSelectMark = null,
    publishCalloutRects = setAnnotationCalloutRects,
  } = {},
) {
  // The arrowhead markers the board's defs hold, in the order first used.
  const arrowMarkers = new Map();
  let viewBox = null;
  let themeVars = readThemeVars();
  // Pooled zero-alloc per-frame screen callout bounds: one padded buffer for
  // detection-label dodging (`publishCalloutRects`) and one hit buffer for
  // click-to-select via `onOverlayClick` (keeping SVG `pointer-events: none`).
  const calloutRectPool = [];
  const calloutHitPool = [];
  let calloutHitCount = 0;

  // Read the camera pose, query port, canvas and view-frustum planes once
  // per projection pass.
  let pose = null;
  let passQuery = null;
  let passCanvas = null;
  let cullingPlanes = null;
  // The renderer's canvas; a viewer with no renderer bound, its own.
  const canvasOf = () => sceneCanvasOf(viewer);
  const records = new Map(); // anno.id -> { key, anno, group, parts }
  const leaving = new Map(); // key -> a removed mark's record while it fades out
  const byKey = new Map(); // key -> record, live or fading
  const timers = new Set();
  const owner = Object.freeze({});
  // Only the renderer whose board the store shows may change or remove it.
  const shown = () => store.board?.owner === owner;
  // Per-point ground height cache. Marks must sit on the real surface, not at
  // sea level — otherwise in elevated cities (Austin ~150 m) they project
  // underground and parallax sinks them at oblique angles. Coarse tiles round
  // a summit off, so a pin placed as the camera flies in would sit far below
  // it: a height found while the ground in view is loading is drawn but asked
  // again each second, and one found over loaded ground is kept (stable, no
  // per-frame jitter) until the ground next finishes loading, when it is
  // asked once more, as the tiles under it may be finer now.
  const heightCache = new Map();
  const HEIGHT_CACHE_SOFT = 600; // target size; over this we evict keys not used this frame
  const HEIGHT_CACHE_HARD = 8000; // absolute ceiling — never exceeded
  // Accepted surface-height range; samples outside it are treated as misses.
  const MIN_SURFACE_HEIGHT = -430;
  const MAX_SURFACE_HEIGHT = 9000;
  const HEIGHT_SAMPLE_BUDGET = 32; // clampNow calls per projection pass
  const HEIGHT_RETRY_MS = 1000; // minimum interval between misses per anchor
  // Fair sampling: keys refused by an exhausted budget queue in arrival order,
  // and each pass reserves budget for the oldest queued keys first, so a fixed
  // iteration order cannot starve anchors beyond the first budget's worth.
  const heightQueue = new Set();
  const heightReserved = new Set(); // queued keys this pass serves first
  const heightRefused = new Set(); // keys refused during this pass
  let heightBudget = HEIGHT_SAMPLE_BUDGET; // unreserved slots left this pass
  let heightRetryTimer = null;
  let heightRetryAt = Infinity;
  let earliestHeightRetry = Infinity;
  let projGen = 0; // bumped each projection frame; entries used this frame are "hot"
  // Times the ground in view has finished loading; a kept height is asked
  // again after the next. A viewer with no globe port cannot say: its
  // heights are kept once found.
  let surfaceLoads = 0;
  let surfaceWasLoaded = true;
  let passSurfaceLoaded = true;
  const surfaceLoaded = () =>
    findGlobe(viewer)?.isSettled?.('surface') !== false;
  // Whether `cached` holds a height kept over the ground loaded now.
  const current = (cached) =>
    cached?.settled === true && cached.loads === surfaceLoads;

  function clearHeightRetryTimer() {
    if (heightRetryTimer !== null) {
      clearTimeout(heightRetryTimer);
      heightRetryTimer = null;
      heightRetryAt = Infinity;
    }
  }

  function scheduleHeightRetry(at) {
    if (!Number.isFinite(at)) {
      clearHeightRetryTimer();
      return;
    }
    if (heightRetryTimer !== null && at === heightRetryAt) return;
    clearHeightRetryTimer();
    heightRetryAt = at;
    heightRetryTimer = setTimeout(
      () => {
        heightRetryTimer = null;
        heightRetryAt = Infinity;
        if (!records.size) return;
        findFrame(viewer)?.requestRender?.('annotations');
      },
      Math.max(0, at - Date.now()),
    );
  }
  function trimHeightCache() {
    if (heightCache.size <= HEIGHT_CACHE_SOFT) return;
    // Evict COLD keys first (not touched this frame), so the marks in view cannot
    // churn their OWN active heights out of cache and force a clampToHeight every frame.
    for (const [k, v] of heightCache) {
      if (heightCache.size <= HEIGHT_CACHE_SOFT) break;
      if (v.gen !== projGen) heightCache.delete(k);
    }
    // Backstop if a single frame legitimately needs more than the soft cap.
    while (heightCache.size > HEIGHT_CACHE_HARD) {
      const oldest = heightCache.keys().next().value;
      if (oldest === undefined) break;
      heightCache.delete(oldest);
    }
  }

  // Re-project every annotation each update frame (every frame while the
  // camera moves or anything holds without a rate: renderGovernor.js) so
  // marks stay glued to the world. postRender runs after the camera/tiles
  // update, so positions are exact.
  const onPostRender = () => {
    if (isUpdateFrame('annotations')) projectAll();
  };
  const removePostRender = findFrame(viewer)?.on('postRender', onPostRender);
  const onStyleChange = () => {
    themeVars = readThemeVars();
    publish();
  };
  if (
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('gev:style-change', onStyleChange);
  }
  const removeLookListener = onOverlayLook(onStyleChange);
  let removeOverlayClick = null;
  if (typeof onSelectMark === 'function') {
    try {
      removeOverlayClick = inputFor(viewer).onOverlayClick((event) => {
        if (
          !calloutHitCount ||
          !isTrackingClickGesture(event?.gesture) ||
          !event?.screenPosition
        )
          return false;
        const px = event.screenPosition.x;
        const py = event.screenPosition.y;
        if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
        for (let i = calloutHitCount - 1; i >= 0; i--) {
          const hit = calloutHitPool[i];
          if (
            px >= hit.x &&
            px <= hit.x + hit.w &&
            py >= hit.y &&
            py <= hit.y + hit.h
          ) {
            onSelectMark(hit.id);
            return true;
          }
        }
        return false;
      });
    } catch {
      /* headless/mock viewer without an input port */
    }
  }

  function color(anno) {
    return MARK_COLOR_CSS[anno.color] || MARK_COLOR_CSS.primary;
  }

  function clearHeights() {
    heightCache.clear();
    heightQueue.clear();
    clearHeightRetryTimer();
  }

  function heightKey(lon, lat) {
    return `${lon.toFixed(5)},${lat.toFixed(5)}`;
  }

  // Best-effort surface height under a coordinate (clamps onto the 3D tiles):
  // the validated height once the tile loads, null until then.
  // `key` and `cached` are the caller's cache lookup for this coordinate.
  function groundHeight(lon, lat, key, cached) {
    if (current(cached)) {
      // Mark hot for this frame + bump to most-recently-used so heights for live
      // marks survive eviction while places we've navigated away from age out.
      cached.gen = projGen;
      heightCache.delete(key);
      heightCache.set(key, cached);
      return cached.h;
    }
    const now = Date.now();
    // Once the surface finishes loading, immediately resample any provisional
    // height captured while loading instead of waiting out its 1 s cooldown.
    if (
      cached &&
      now < cached.nextAttempt &&
      !(passSurfaceLoaded && cached.loading)
    ) {
      cached.gen = projGen;
      if (cached.loading && cached.nextAttempt < earliestHeightRetry) {
        earliestHeightRetry = cached.nextAttempt;
      }
      return cached.h ?? null;
    }
    if (heightReserved.has(key)) {
      heightReserved.delete(key);
    } else if (heightBudget > 0) {
      heightBudget--;
    } else {
      heightRefused.add(key);
      if (cached) cached.gen = projGen;
      return cached?.h ?? null;
    }
    try {
      const heights = heightsOf(viewer);
      if (heights.supported().clamp) {
        // A miss is tiles not ready.
        const c = heights.clampNow(fromDegrees(lon, lat, 0));
        if (c) {
          const h = toLonLatH(c)?.height;
          if (
            Number.isFinite(h) &&
            h > MIN_SURFACE_HEIGHT &&
            h < MAX_SURFACE_HEIGHT
          ) {
            const loadedNow = passSurfaceLoaded;
            const retryAt = now + HEIGHT_RETRY_MS;
            heightCache.set(
              key,
              loadedNow
                ? { h, settled: true, loads: surfaceLoads, gen: projGen }
                : {
                    h,
                    settled: false,
                    loading: true,
                    gen: projGen,
                    nextAttempt: retryAt,
                  },
            );
            if (!loadedNow && retryAt < earliestHeightRetry) {
              earliestHeightRetry = retryAt;
            }
            return h;
          }
        }
      }
    } catch {
      /* tiles not ready */
    }
    // A miss keeps the height found before, if any.
    const h = cached?.h ?? null;
    const retryAt = now + HEIGHT_RETRY_MS;
    const loadingNow = !passSurfaceLoaded;
    heightCache.set(key, {
      ...(h === null ? {} : { h }),
      settled: false,
      loading: loadingNow,
      gen: projGen,
      nextAttempt: retryAt,
    });
    if (loadingNow && retryAt < earliestHeightRetry) {
      earliestHeightRetry = retryAt;
    }
    return h;
  }

  // Clear and Undo change many marks at once (see batch()). Inside a batch
  // add, remove and sync only record what changed; the board is projected
  // and published once when the outermost batch ends, not once per mark.
  let batchDepth = 0;
  let batchProject = false; // a sync or an add asked for a projection
  let batchForce = false; // an add: the board is published even if unchanged
  let batchPublish = false; // a remove changed the board
  let batchAdded = []; // records added in this batch, in order
  let batchOnFailed = null;
  // The keys the batch's one expiry timer takes off the board.
  let leavingGroup = null;

  /**
   * Run `fn`, which adds, removes and syncs marks, and present the result
   * once at the end. A mark whose add cannot be projected is unwound as a
   * plain add() unwinds it, one mark at a time in the order added, and
   * reported to `onFailed(anno, error)`; with no `onFailed` the first such
   * error is thrown once every mark has had its turn.
   * @template T
   * @param {() => T} fn
   * @param {(anno: object, error: unknown) => void} [onFailed]
   * @returns {T}
   */
  function batch(fn, onFailed) {
    if (batchDepth === 0) batchOnFailed = onFailed || null;
    batchDepth += 1;
    let finished = false;
    try {
      const value = fn();
      finished = true;
      return value;
    } finally {
      batchDepth -= 1;
      if (batchDepth === 0) {
        try {
          endBatch();
        } catch (error) {
          // A throw from fn wins over one from presenting its result.
          if (finished) throw error;
        }
      }
    }
  }

  function endBatch() {
    const added = batchAdded;
    const project = batchProject;
    const force = batchForce;
    const changed = batchPublish;
    const onFailed = batchOnFailed;
    batchAdded = [];
    batchProject = false;
    batchForce = false;
    batchPublish = false;
    batchOnFailed = null;
    leavingGroup = null;
    let failure = null;
    if (project) {
      try {
        projectAll({ force });
      } catch (error) {
        if (!added.length) throw error;
        failure = replayAdds(added, onFailed);
      }
    } else if (changed) {
      publish();
    }
    // Draw-on / fade-in on the next frame, as add() does for one mark.
    const entering = added.filter((rec) => records.get(rec.anno.id) === rec);
    if (entering.length) {
      requestAnimationFrame(() => {
        for (const rec of entering) rec.group.entered = true;
        publish();
      });
    }
    if (failure) throw failure.error;
  }

  /**
   * The batch's projection failed: add its marks again one at a time, as
   * add() would have, so each one that fails is unwound and reported alone.
   */
  function replayAdds(added, onFailed) {
    const live = added.filter((rec) => records.get(rec.anno.id) === rec);
    for (const rec of live) {
      records.delete(rec.anno.id);
      byKey.delete(rec.key);
    }
    let failure = null;
    for (const rec of live) {
      records.set(rec.anno.id, rec);
      byKey.set(rec.key, rec);
      try {
        publish({ force: true });
        projectAll();
      } catch (error) {
        records.delete(rec.anno.id);
        byKey.delete(rec.key);
        try {
          publish({ force: true });
        } catch {
          /* the board is unreachable */
        }
        if (records.size === 0) clearHeights();
        if (onFailed) onFailed(rec.anno, error);
        else failure ||= { error };
      }
    }
    return failure;
  }

  /** Take a removed mark off the board once its 360 ms fade has run. */
  function leaveLater(key) {
    // One timer takes a whole batch's marks: they all left together.
    if (batchDepth > 0 && leavingGroup) {
      leavingGroup.push(key);
      return;
    }
    const keys = [key];
    let timer;
    try {
      timer = window.setTimeout(() => {
        timers.delete(timer);
        for (const left of keys) {
          leaving.delete(left);
          byKey.delete(left);
        }
        publish();
      }, 360);
    } catch (error) {
      leaving.delete(key);
      throw error;
    }
    if (leaving.has(key)) timers.add(timer);
    if (batchDepth > 0) leavingGroup = keys;
  }

  // Callout cards the view sizes together (every card an Undo brings back)
  // share one projection, run once the view has attached them all.
  let projectQueued = false;
  function projectSoon() {
    if (projectQueued) return;
    projectQueued = true;
    queueMicrotask(() => {
      projectQueued = false;
      if (!records.size) return;
      projectAll();
      findFrame(viewer)?.requestRender?.('annotations');
    });
  }

  // A label in a script whose font loads on first use was measured without it.
  function onFontsLoaded() {
    let sized = false;
    for (const { parts } of records.values())
      if (parts.label?.element) sized = sizeCallout(parts.label) || sized;
    if (sized) projectSoon();
  }
  globalThis.document?.fonts?.addEventListener?.('loadingdone', onFontsLoaded);

  function add(anno) {
    const c = color(anno);
    const group = { opacity: '0', display: '', entered: false };
    const parts = {};

    if (anno.type === 'arrow' && anno.to) {
      parts.pathCasing = svgPart('path', {
        class: 'gev-anno-arrow-casing gev-draw',
        fill: 'none',
        stroke: ANNOTATION_CASING_CSS,
        'stroke-opacity': '0.56',
        'stroke-width': '3.6',
      });
      parts.path = svgPart('path', {
        class: 'gev-anno-arrow gev-draw',
        fill: 'none',
        stroke: c,
        'stroke-width': '2',
        'marker-end': `url(#gev-arrow-${anno.color || 'primary'})`,
      });
      ensureArrowMarker(arrowMarkers, anno.color || 'primary', c);
      parts.label = makeCallout(
        anno.outlineUnavailable
          ? outlineUnavailableLabel(anno.label)
          : anno.label,
        c,
        anno,
      );
    } else {
      // pin / highlight / label — crisp tactical dot, hairline ring for pin/highlight,
      // static selection halo when selected, solid leader, and tactical callout pill.
      if (anno.type !== 'label') {
        parts.ringInner = svgPart('circle', {
          class: 'gev-anno-ring',
          fill: 'none',
          stroke: c,
          'stroke-width': '1.15',
          'stroke-opacity': '0.55',
          r: String(RING_INNER_R),
        });
      }
      parts.selectHalo = svgPart('circle', {
        class: 'gev-anno-select-halo',
        fill: 'none',
        stroke: c,
        'stroke-width': '1.25',
        'stroke-opacity': '0.85',
        r: String(SELECT_HALO_R),
      });
      parts.selectHalo.display = anno.selected ? '' : 'none';
      parts.dot = svgPart('circle', {
        class: 'gev-anno-dot',
        fill: c,
        stroke: ANNOTATION_CASING_CSS,
        'stroke-width': '1.2',
        r: String(anno.type === 'label' ? LABEL_DOT_R : DOT_R),
      });
      parts.leader = svgPart('line', {
        class: 'gev-anno-leader',
        stroke: c,
        'stroke-width': anno.selected ? '1.5' : '1.25',
        'stroke-opacity': anno.selected ? '0.92' : '0.65',
      });
      parts.label = makeCallout(
        anno.outlineUnavailable
          ? outlineUnavailableLabel(anno.label)
          : anno.label,
        c,
        anno,
      );
    }

    // Record the mark BEFORE it reaches the board, then unwind on any throw
    // from here down (projectAll reaches into the renderer and can fail on a lost
    // context). Previously a throw past the insert left an ORPHANED mark: the
    // engine's rollback only deletes its own map entry, so the next annotate
    // of the same geometry stacked a fresh mark on top of the corpse.
    const rec = { key: ++marks, anno, group, parts, drawn: false };
    // Only the last thing pointed at speaks: an earlier bubble becomes a label.
    if (parts.label?.bubble)
      for (const { parts: earlier } of records.values())
        if (earlier.label) earlier.label.bubble = false;
    records.set(anno.id, rec);
    byKey.set(rec.key, rec);
    if (batchDepth > 0) {
      batchAdded.push(rec);
      batchProject = true;
      batchForce = true;
      return;
    }
    try {
      publish({ force: true });
      // Trigger draw-on / fade-in on the next frame, once the view has the
      // mark in the document. The draw-on effect uses a fixed
      // stroke-dasharray of 1400 (see CSS); the view reports the end of the
      // dashoffset transition, after which the stroke drops its dasharray so
      // a stroke longer than 1400px reads solid (H6).
      requestAnimationFrame(() => {
        group.entered = true;
        publish();
      });
      projectAll();
    } catch (error) {
      // Hard, immediate unwind — a mark that never finished has nothing to
      // fade out, and the caller (engine rollback) must find a clean board.
      records.delete(anno.id);
      byKey.delete(rec.key);
      try {
        publish({ force: true });
      } catch {
        /* the board is unreachable */
      }
      if (records.size === 0) clearHeights();
      throw error;
    }
  }

  /**
   * Re-seat a progressive area upgrade without replacing its SVG group. The hybrid
   * renderer converts the pending reticle to a centroid label; keeping the group
   * preserves element identity and prevents the old/new 320 ms fades from overlapping.
   */
  function update(anno, { empty = false } = {}) {
    const rec = records.get(anno.id);
    if (!rec) {
      if (!empty) add(anno);
      return;
    }
    rec.anno = anno;
    if (anno.outlineUnavailable && rec.parts.label) {
      rec.parts.label.text = outlineUnavailableLabel(anno.label);
      // Re-measure once the view shows the new text.
      const label = rec.parts.label;
      publish();
      void nextTick(() => {
        if (rec.parts.label !== label || !sizeCallout(label)) return;
        projectAll();
        publish();
      });
    }

    if (empty) {
      rec.parts = {};
      rec.hidden = true;
      projectAll();
      return;
    }
    rec.hidden = false;

    // Pending areas are initially rendered by this branch as point reticles. On
    // outline resolution the hybrid renderer changes only their screen proxy to a
    // label, whose dot/leader/callout already exist; remove the hairline ring and
    // keep every remaining node (especially the group and callout) alive.
    if (anno.type === 'label' && rec.parts.dot) {
      delete rec.parts.ringInner;
      rec.parts.dot.set.r = String(LABEL_DOT_R);
      projectAll();
      return;
    }

    // Area-type updates route through the hybrid proxy only.
  }

  // The window position of a point at its surface height (0 m until that is
  // sampled), or null when it is not in view. A point of an arrow (`connector`)
  // is sampled even outside the view, so the visible end runs to the real
  // height of the hidden one.
  function project(lon, lat, connector = false) {
    if (!pose) return null;
    // Anchor at the real surface height (cached + validated), so marks sit on
    // the ground/building instead of at sea level. A kept height stays put
    // between loads (no per-frame jitter that earlier broke nearby projections).
    const key = heightKey(lon, lat);
    const cached = heightCache.get(key);
    let sample = true;
    if (!current(cached)) {
      // Unsettled: before sampling, cull only if the whole height range is hidden.
      const low = fromDegrees(lon, lat, MIN_SURFACE_HEIGHT);
      const high = fromDegrees(lon, lat, MAX_SURFACE_HEIGHT);
      if (heightRangeHidden(low, high)) return null;
      // A lone point outside the view is not sampled; the entry keeps its
      // retry time.
      sample = connector || !rangeOutsideView(low, high);
      if (!sample && cached) cached.gen = projGen;
    }
    const height = sample
      ? groundHeight(lon, lat, key, cached)
      : (cached?.h ?? null);
    const world = fromDegrees(lon, lat, height ?? 0);
    // Reject points behind the camera (they produce wrapped/extreme coords).
    if (behindEye(world)) return null;
    // Reject points beyond the globe horizon.
    const query = passQuery;
    if (!query || query.isOccluded(world)) return null;
    const win = query.project(world);
    if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) return null;
    // Reject absurd off-screen projections (anchor not in view).
    const canvas = passCanvas;
    const w = canvas.clientWidth || canvas.width;
    const h = canvas.clientHeight || canvas.height;
    if (win.x < -w || win.x > 2 * w || win.y < -h || win.y > 2 * h) return null;
    return { x: win.x, y: win.y };
  }

  // Points along one surface normal are linear in height, and each rejection
  // region (behind the camera plane; the occluder's cone beyond the horizon
  // plane) is convex. So when both height-range endpoints fail the SAME test,
  // every intermediate height fails it too. Mixed failures prove nothing.
  function heightRangeHidden(low, high) {
    if (behindEye(low) && behindEye(high)) return true;
    return Boolean(passQuery?.isOccluded(low) && passQuery.isOccluded(high));
  }

  // Whether the height range lies wholly outside one view-frustum plane, so
  // no accepted height under the point is in view.
  function rangeOutsideView(low, high) {
    if (!cullingPlanes) return false;
    for (const { normal, w } of cullingPlanes)
      if (dot(normal, low) + w < 0 && dot(normal, high) + w < 0) return true;
    return false;
  }

  // Whether `point` is on or behind the camera plane (needs a pose).
  function behindEye(point) {
    const eye = pose.position;
    const look = pose.direction;
    return (
      (point.x - eye.x) * look.x +
        (point.y - eye.y) * look.y +
        (point.z - eye.z) * look.z <=
      0
    );
  }

  // Tracked-entity z-order: the tracked aircraft is a Cesium billboard in the
  // CANVAS, which sits BELOW this SVG overlay (z-90, HTML over canvas). So a screen mark
  // could hide it. After layout, any mark whose ACTUAL projected bounding box (rings,
  // leader, arrow, callout card — not just the anchor) INTERSECTS the
  // tracked subject's screen FOOTPRINT is faded. The complete card footprint comes
  // from the host's ACTUAL painted rectangle after final layout; the billboard extent
  // is unioned for aircraft/satellites that also own a native tracked graphic.
  const TRACKED_BBOX_MARGIN = 8; // px buffer added around the footprint
  // Ease toward hidden(0) / visible(1): this share of the gap closes in one
  // 60 Hz frame (about 200 ms to settle), scaled by elapsed time so the fade
  // takes as long at any refresh rate.
  const TRACKED_FADE_EASE = 0.22;
  const TRACKED_FADE_FRAME_MS = 1000 / 60;
  let trackedFadeAtMs = -Infinity;
  const TRACKED_HYSTERESIS_PX = 18; // dead-band so the overlap test can't flip-flop

  // Evaluate a NearFarScalar (billboard scaleByDistance) at a camera distance.
  function nearFarValue(nfs, dist) {
    if (dist <= nfs.near) return nfs.nearValue;
    if (dist >= nfs.far) return nfs.farValue;
    const t = (dist - nfs.near) / (nfs.far - nfs.near);
    return nfs.nearValue + t * (nfs.farValue - nfs.nearValue);
  }
  // Tracked-subject screen footprint, or null when neither host card nor native
  // tracked graphic painted. The host rectangle is authoritative for the card.
  function trackedEntityRect() {
    const trackedId = activeTrackedReadoutId();
    const painted = trackedId
      ? overlayPaintRect(TRACKED_OVERLAY_SOURCE_ID, trackedId)
      : null;
    let left = painted?.x;
    let right = painted ? painted.x + painted.w : undefined;
    let top = painted?.y;
    let bottom = painted ? painted.y + painted.h : undefined;

    const followed = followedOf(viewer);
    const displayPosition = followed?.displayPosition;
    const world =
      typeof displayPosition === 'function' ? displayPosition() : null;
    const win = world ? (passQuery?.project(world) ?? null) : null;

    // Billboard box — centered on the anchor, magnified by scaleByDistance, from
    // the size the tracking layer recorded for its sprite.
    const sprite = followed?.sprite;
    if (sprite && win && Number.isFinite(win.x) && Number.isFinite(win.y)) {
      const baseW = sprite.width ?? 28;
      const baseH = sprite.height ?? 28;
      let scale = 1;
      const sbd = sprite.scaleByDistance;
      // No eye to measure from: the sprite's own size.
      if (sbd && pose)
        scale = nearFarValue(sbd, distance(pose.position, world));
      const hw = (baseW * scale) / 2;
      const hh = (baseH * scale) / 2;
      const bbLeft = win.x - hw;
      const bbRight = win.x + hw;
      const bbTop = win.y - hh;
      const bbBottom = win.y + hh;
      left = Number.isFinite(left) ? Math.min(left, bbLeft) : bbLeft;
      right = Number.isFinite(right) ? Math.max(right, bbRight) : bbRight;
      top = Number.isFinite(top) ? Math.min(top, bbTop) : bbTop;
      bottom = Number.isFinite(bottom) ? Math.max(bottom, bbBottom) : bbBottom;
    }
    if (![left, right, top, bottom].every(Number.isFinite)) return null;

    const m = TRACKED_BBOX_MARGIN;
    return {
      left: left - m,
      right: right + m,
      top: top - m,
      bottom: bottom + m,
    };
  }

  function projectAll({ force = false } = {}) {
    if (!records.size) {
      calloutHitCount = 0;
      publishCalloutRects?.(viewer, calloutRectPool, 0);
      publish({ force });
      return;
    }
    heightReserved.clear();
    for (const key of heightQueue) {
      if (heightReserved.size >= HEIGHT_SAMPLE_BUDGET) break;
      heightReserved.add(key);
    }
    heightBudget = HEIGHT_SAMPLE_BUDGET - heightReserved.size;
    heightRefused.clear();
    earliestHeightRetry = Infinity;
    projGen += 1; // new frame: entries touched below are "hot" and survive trimming
    const loaded = surfaceLoaded();
    passSurfaceLoaded = loaded;
    if (loaded && !surfaceWasLoaded) surfaceLoads += 1;
    surfaceWasLoaded = loaded;
    pose = findCamera(viewer)?.pose() ?? null;
    cullingPlanes = viewPlanes(pose);
    passQuery = findQuery(viewer);
    passCanvas = canvasOf();
    const trackedRect = trackedEntityRect();
    const canvas = passCanvas;
    const h = canvas.clientHeight || canvas.height;
    const w = canvas.clientWidth || canvas.width;
    viewBox = `0 0 ${w} ${h}`;
    // Shrink point-marker geometry as the camera pulls back (declutter the blob).
    const mScale = markScale(
      Number.isFinite(pose?.height) ? pose.height : 1000,
    );

    for (const rec of records.values()) {
      const { anno, group, parts } = rec;
      // A mark hidden from Draw's list is not projected, so it neither shows
      // nor pushes a visible callout aside in the placement below.
      if (rec.hidden || anno.hidden) {
        group.display = 'none';
        continue;
      }
      // The last frame's tracked fade holds until this frame's is measured.
      group.opacity = String(
        (anno.alpha ?? 1) *
          (rec._trackedFade !== undefined && rec._trackedFade !== 1
            ? rec._trackedFade
            : 1),
      );

      if (parts.label) {
        const nextTransient = Boolean(anno.transient);
        const nextSelected = Boolean(anno.selected);
        if (parts.label.transient !== nextTransient) {
          parts.label.transient = nextTransient;
          if (parts.label.element) sizeCallout(parts.label);
        }
        parts.label.selected = nextSelected;
      }

      if (anno.type === 'arrow' && parts.path) {
        const a = project(anno.anchor.lon, anno.anchor.lat, true);
        const b = project(anno.to.lon, anno.to.lat, true);
        if (a && b) {
          // gentle arc so the connector reads as a drawn gesture, not a ruler line
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = hypot2(dx, dy) || 1;
          const bow = Math.min(60, len * 0.18);
          const ctrlX = mx - (dy / len) * bow;
          const ctrlY = my + (dx / len) * bow;
          const pathD = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
          parts.path.set.d = pathD;
          parts.path.set['stroke-width'] = anno.selected ? '2.75' : '2';
          if (parts.pathCasing) {
            parts.pathCasing.set.d = pathD;
            parts.pathCasing.set['stroke-width'] = anno.selected
              ? '4.5'
              : '3.6';
          }
          group.display = '';
          // Anchor the label to the (stable) endpoint midpoint, lifted toward the bow.
          if (parts.label)
            positionCallout(
              parts.label,
              mx + (ctrlX - mx) * 0.5,
              my + (ctrlY - my) * 0.5 - 8,
              true,
            );
        } else {
          group.display = 'none';
        }
      } else {
        const p = project(anno.anchor.lon, anno.anchor.lat);
        if (p) {
          group.display = '';
          const baseDotR = anno.type === 'label' ? LABEL_DOT_R : DOT_R;
          if (parts.selectHalo) {
            parts.selectHalo.display = anno.selected ? '' : 'none';
          }
          for (const [part, radius] of [
            [parts.dot, baseDotR],
            [parts.selectHalo, SELECT_HALO_R],
            [parts.ringInner, RING_INNER_R],
          ]) {
            if (!part) continue;
            part.set.cx = p.x.toFixed(1);
            part.set.cy = p.y.toFixed(1);
            part.set.r = (radius * mScale).toFixed(1);
          }
          if (parts.label) {
            // Keep point-marker pills clear of the r=9 hairline target ring.
            const offsetX = anno.type === 'label' ? 14 : 18;
            let lx = p.x + offsetX * mScale;
            let ly = p.y - 28 * mScale;
            if (parts.label.bubble) {
              if (!parts.label.sized) sizeCallout(parts.label);
              const at = placeBubble(p, parts.label, { width: w });
              lx = at.x;
              ly = at.y;
            }
            parts.label.anchor = p;
            positionCallout(parts.label, lx, ly, false);
            if (parts.leader) {
              parts.leader.display = parts.label.bubble ? 'none' : '';
              parts.leader.set.x1 = p.x.toFixed(1);
              parts.leader.set.y1 = p.y.toFixed(1);
              parts.leader.set.x2 = lx.toFixed(1);
              parts.leader.set.y2 = (ly + parts.label.height).toFixed(1);
              parts.leader.set['stroke-width'] = anno.selected ? '1.5' : '1.25';
              parts.leader.set['stroke-opacity'] = anno.selected
                ? '0.92'
                : '0.65';
              parts.label._leader = parts.leader; // so de-collision can re-point it
            }
          }
        } else {
          group.display = 'none';
        }
      }
    }
    // Still-refused queued keys keep their place; new refusals join the back.
    // Keys no longer requesting a sample (settled, culled, removed) drop out.
    for (const key of heightQueue)
      if (!heightRefused.has(key)) heightQueue.delete(key);
    for (const key of heightRefused) heightQueue.add(key);
    // Trimmed once every anchor in view has been marked hot this pass, so
    // no anchor loses the height it was drawn at to one sampled before it.
    trimHeightCache();
    // Remaining anchors that exceeded the per-frame height-clamping budget
    // need one follow-up frame to drain their queue, then the scene can idle.
    if (heightRefused.size > 0) {
      findFrame(viewer)?.requestRender?.('annotations');
    }
    scheduleHeightRetry(earliestHeightRetry);

    // Keep clustered callouts readable.
    const placed = [];
    for (const rec of records.values()) {
      const cal = rec.parts.label;
      if (
        cal &&
        cal.sized &&
        rec.group.display !== 'none' &&
        Number.isFinite(cal._x)
      ) {
        placed.push(cal);
      }
    }
    if (placed.length > 1) decollideCallouts(placed);
    placeCalloutsAboveVoicePreview(placed, w, h);

    // Publish pooled screen callout bounds for zero-alloc detection dodging and
    // click-to-select hit testing.
    calloutHitCount = 0;
    for (let i = 0; i < placed.length; i++) {
      const cal = placed[i];
      if (!Number.isFinite(cal._x) || !Number.isFinite(cal._y)) continue;
      let colRect = calloutRectPool[calloutHitCount];
      if (!colRect) {
        colRect = { x: 0, y: 0, w: 0, h: 0 };
        calloutRectPool[calloutHitCount] = colRect;
      }
      colRect.x = cal._x - CALLOUT_COLLISION_PAD_PX;
      colRect.y = cal._y - CALLOUT_COLLISION_PAD_PX;
      colRect.w = cal.width + CALLOUT_COLLISION_PAD_PX * 2;
      colRect.h = cal.height + CALLOUT_COLLISION_PAD_PX * 2;

      let hitRect = calloutHitPool[calloutHitCount];
      if (!hitRect) {
        hitRect = { id: '', x: 0, y: 0, w: 0, h: 0 };
        calloutHitPool[calloutHitCount] = hitRect;
      }
      hitRect.id = cal.annoId || '';
      hitRect.x = cal._x - CALLOUT_HIT_PAD_PX;
      hitRect.y = cal._y - CALLOUT_HIT_PAD_PX;
      hitRect.w = cal.width + CALLOUT_HIT_PAD_PX * 2;
      hitRect.h = cal.height + CALLOUT_HIT_PAD_PX * 2;
      calloutHitCount++;
    }
    publishCalloutRects?.(viewer, calloutRectPool, calloutHitCount);

    publish({ force });
    // Tracked-entity z-order — measured once the view shows this frame's
    // geometry (still before the browser paints it).
    const fading = [...records.values()].some(
      (rec) => rec._trackedFade !== undefined && rec._trackedFade !== 1,
    );
    if ((trackedRect || fading) && !trackedPending) {
      trackedPending = true;
      void nextTick(() => {
        trackedPending = false;
        fadeTracked(trackedRect);
      });
    }
  }

  let trackedPending = false;

  // Runs AFTER all geometry + callout de-collision are in the document so each
  // group's bbox reflects its final on-screen extent. Any mark whose bbox
  // INTERSECTS the tracked entity's screen footprint is faded toward FULLY
  // HIDDEN (target 0, not a partial dim) so the tracked plane/ship reads as
  // genuinely ON TOP. The fade is EASED per frame (no abrupt pop as the entity
  // crosses a mark) and reverses smoothly when it moves off. Every screen mark
  // here is point-like (pins/labels/reticles/arrows) — the big area/route
  // footprints live in the world layer — so fully hiding an overlapped one is
  // safe and not jarring.
  function fadeTracked(trackedRect) {
    if (!shown()) return;
    const nowMs = performance.now();
    // A gap longer than a slow frame means the fade was not running (nothing
    // followed): it starts again as from one 60 Hz frame.
    const gapMs = nowMs - trackedFadeAtMs;
    const stepMs = gapMs >= 0 && gapMs <= 100 ? gapMs : TRACKED_FADE_FRAME_MS;
    trackedFadeAtMs = nowMs;
    const ease =
      1 - Math.pow(1 - TRACKED_FADE_EASE, stepMs / TRACKED_FADE_FRAME_MS);
    let changed = false;
    let stillFading = false;
    for (const rec of records.values()) {
      const { anno, group } = rec;
      if (group.display === 'none') continue;
      const cur = rec._trackedFade ?? 1;
      let overlapping = false;
      if (trackedRect) {
        let bb = null;
        try {
          bb = rec.element?.getBBox() ?? null;
        } catch {
          bb = null;
        }
        if (bb && (bb.width !== 0 || bb.height !== 0)) {
          // HYSTERESIS: a mark that's already hidden must clear the rect by
          // TRACKED_HYSTERESIS_PX before it starts showing again; one that's visible fades
          // as soon as it touches. The dead-band stops the overlap test from flip-flopping
          // frame-to-frame (the pulsing reticle stroke + de-collided cards keep the bbox in
          // motion), which was the source of the flicker.
          const m = cur < 0.5 ? TRACKED_HYSTERESIS_PX : 0;
          overlapping =
            bb.x <= trackedRect.right + m &&
            bb.x + bb.width >= trackedRect.left - m &&
            bb.y <= trackedRect.bottom + m &&
            bb.y + bb.height >= trackedRect.top - m;
        }
      }
      const target = overlapping ? 0 : 1;
      const next = cur + (target - cur) * ease;
      rec._trackedFade = Math.abs(next - target) < 0.02 ? target : next;
      if (rec._trackedFade !== target) stillFading = true;
      // The base alpha applies unless faded. (The CSS `transition: opacity` was
      // removed from .gev-anno so this JS ease is the ONLY easing —
      // previously the two fought and produced an opacity oscillation.)
      const opacity = String(
        (anno.alpha ?? 1) * (rec._trackedFade !== 1 ? rec._trackedFade : 1),
      );
      if (opacity !== group.opacity) {
        group.opacity = opacity;
        changed = true;
      }
    }
    if (changed) publish();
    if (stillFading) findFrame(viewer)?.requestRender?.('annotations');
  }

  /** One mark as its view renders it. */
  function markView(rec, fading) {
    return {
      key: rec.key,
      className: fading
        ? 'gev-anno gev-out'
        : rec.group.entered
          ? 'gev-anno gev-in'
          : 'gev-anno',
      opacity: rec.group.opacity,
      display: rec.group.display,
      drawn: rec.drawn,
      children: partViews(rec.parts),
    };
  }

  /** The board as its view renders it: one entry per live or fading mark. */
  function boardView() {
    return {
      owner,
      viewBox,
      themeVars,
      markers: [...arrowMarkers].map(([key, fill]) => ({ key, fill })),
      // In the order the marks were added, fading ones where they were.
      marks: [
        ...[...records.values()].map((rec) => markView(rec, false)),
        ...[...leaving.values()].map((rec) => rec.view),
      ].sort((a, b) => a.key - b.key),
    };
  }

  /** Present the board; an unchanged one is not sent again unless forced. */
  function publish({ force = false } = {}) {
    if (!shown()) return;
    const board = boardView();
    // The board shown is this renderer's last one (`shown()`).
    if (!force && sameView(board, store.board)) return;
    store.publish(board);
  }

  /** Take (or, with null, drop) an element the view rendered for a mark. */
  function attach(key, kind, element) {
    const rec = byKey.get(key);
    if (!rec) return;
    if (kind === 'group') {
      rec.element = element;
      // Lay the new mark out before its next-frame `gev-in`, so the draw-on
      // transition starts from the undrawn stroke.
      try {
        element?.getBBox();
      } catch {
        /* not laid out */
      }
    } else if (kind === 'text' && rec.parts.label) {
      rec.parts.label.element = element;
      // Size the card to its text once the text is in the document.
      if (element && sizeCallout(rec.parts.label) && records.has(rec.anno.id))
        projectSoon();
    }
  }

  /** The draw-on stroke finished: it reads solid from now on. */
  function drawn(key) {
    const rec = byKey.get(key);
    if (!rec || rec.drawn) return;
    rec.drawn = true;
    publish();
  }

  function remove(anno) {
    const rec = records.get(anno.id);
    if (!rec) return;
    // The fading mark keeps the look it had; it leaves the board after 360 ms.
    // Each board holds this same view, so it is frozen.
    rec.view = frozen(markView(rec, true));
    leaving.set(rec.key, rec);
    leaveLater(rec.key);
    records.delete(anno.id);
    if (batchDepth > 0) batchPublish = true;
    else publish();
    // Board emptied → drop accumulated height samples (natural reset point).
    if (records.size === 0) clearHeights();
  }

  function sync() {
    // Positioning is driven by the postRender loop; a batch projects once.
    if (batchDepth > 0) batchProject = true;
    else projectAll();
  }

  function destroy() {
    try {
      removePostRender?.();
    } catch {
      /* torn down */
    }
    try {
      removeOverlayClick?.();
    } catch {
      /* torn down */
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('gev:style-change', onStyleChange);
    }
    removeLookListener();
    globalThis.document?.fonts?.removeEventListener?.(
      'loadingdone',
      onFontsLoaded,
    );
    calloutHitCount = 0;
    publishCalloutRects?.(viewer, calloutRectPool, 0);
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    if (shown()) {
      store.connect(null);
      store.publish(null);
    }
    batchAdded = [];
    leavingGroup = null;
    records.clear();
    leaving.clear();
    byKey.clear();
    clearHeights();
  }

  // Claim the board; from here on only this renderer's own board changes.
  store.publish(boardView());
  store.connect({
    attach: (from, key, kind, element) => {
      if (from === owner && shown()) attach(key, kind, element);
    },
    drawn: (from, key) => {
      if (from === owner && shown()) drawn(key);
    },
  });

  return { add, update, remove, sync, batch, destroy };
}

// --- SVG helpers ------------------------------------------------------------

/**
 * One SVG element of a mark as plain data: the attributes it starts with, the
 * ones each frame sets, and whether it is shown.
 */
function svgPart(tag, attrs) {
  return { tag, attrs, set: {}, display: '' };
}

/**
 * Whether two boards render the same. Boards hold only plain records,
 * arrays and strings, built afresh each time; the values one board passes to
 * the next (the owner, the theme, a fading mark's view) are frozen, so the
 * same one is the same value and is not walked.
 */
function sameView(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys)
    if (!Object.hasOwn(b, key) || !sameView(a[key], b[key])) return false;
  return true;
}

/** Freeze a value and everything in it. */
function frozen(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}

/** A mark's parts in document order, as the view renders them. */
function partViews(parts) {
  const views = [];
  const element = (key, part) =>
    views.push({
      key,
      tag: part.tag,
      attrs: { ...part.attrs, ...part.set },
      display: part.display,
    });
  if (parts.pathCasing) element('path-casing', parts.pathCasing);
  if (parts.path) element('path', parts.path);
  if (parts.ringInner) element('ring-inner', parts.ringInner);
  if (parts.selectHalo) element('select-halo', parts.selectHalo);
  if (parts.dot) element('dot', parts.dot);
  if (parts.leader) element('leader', parts.leader);
  const label = parts.label;
  if (label)
    views.push({
      key: 'callout',
      tag: 'callout',
      text: label.text,
      name: label.name,
      fill: label.fill,
      transient: Boolean(label.transient),
      selected: Boolean(label.selected),
      textX: label.transient ? '15' : '9',
      midY: String((label.height || 22) / 2),
      transform: label.transform,
      bubble: label.bubble ? bubbleView(label) : null,
      // The card is sized to its text once the text has been measured.
      card: label.sized
        ? { width: String(label.width), height: String(label.height) }
        : {},
      accent: label.sized
        ? { height: String(Math.max(8, label.height - 4)), x: '0', y: '2' }
        : {},
    });
  return views;
}

/** The speech bubble of a callout, drawn from the callout's own corner. */
function bubbleView(label) {
  const { anchor, sized, width, height } = label;
  return {
    ...bubbleLines(label.text),
    path:
      sized && anchor
        ? bubblePath(width, height, {
            x: anchor.x - label._x,
            y: anchor.y - label._y,
          })
        : null,
  };
}

/**
 * The name a hand-drawn mark's label starts with. A flight-time area's own name
 * is the whole title ("Arusha · 45 min · Helicopter"), so there it is the place,
 * as long as the name starts with the place and time.
 */
function labelName(anno) {
  const { name = null, reach } = anno ?? {};
  return (reach && reachPlace(name, reachView(reach))) || name;
}

function makeCallout(text, c, anno = null) {
  if (!text) return null;
  return {
    annoId: anno?.id ?? null,
    text,
    name: labelName(anno),
    fill: c,
    transient: Boolean(anno?.transient),
    selected: Boolean(anno?.selected),
    bubble: anno?.bubble === true && anno.type !== 'arrow',
    anchor: null,
    element: null,
    transform: null,
    width: 0,
    height: 22,
    sized: false,
  };
}

/** Size a callout to its rendered text; false until the text is laid out. */
function sizeCallout(callout) {
  try {
    const bbox = callout.element.getBBox();
    if (callout.bubble) {
      callout.width = Math.max(60, Math.ceil(bbox.width) + 24);
      callout.height = bubbleLines(callout.text).fact ? 46 : 30;
      callout.sized = true;
      return true;
    }
    const padX = callout.transient ? 23 : 17;
    const w = Math.max(28, Math.ceil(bbox.width + padX));
    const h = Math.max(22, Math.ceil(bbox.height + 8));
    callout.width = w;
    callout.height = h;
    callout.sized = true;
    return true;
  } catch {
    /* not laid out yet */
    return false;
  }
}

function positionCallout(callout, x, y, center) {
  if (!callout.sized) sizeCallout(callout);
  const tx = center ? x - callout.width / 2 : x;
  callout._x = tx;
  callout._y = y;
  callout.transform = `translate(${tx.toFixed(1)}, ${y.toFixed(1)})`;
}

/**
 * Nudge overlapping callout cards apart so labels stay readable when several
 * marks cluster on screen. Simple top-down sweep: each card that overlaps an
 * earlier one is pushed just below it. O(n²) but n is small.
 */
function decollideCallouts(callouts) {
  // The bubble keeps its place; the labels around it move.
  callouts.sort((a, b) => b.bubble - a.bubble || a._y - b._y);
  for (let i = 0; i < callouts.length; i++) {
    const a = callouts[i];
    for (let j = 0; j < i; j++) {
      const b = callouts[j];
      const overlapX = a._x < b._x + b.width + 6 && a._x + a.width + 6 > b._x;
      const overlapY = a._y < b._y + b.height && a._y + a.height > b._y;
      if (overlapX && overlapY) {
        a._y = b._y + b.height + 5;
        a.transform = `translate(${a._x.toFixed(1)}, ${a._y.toFixed(1)})`;
        if (a._leader) {
          a._leader.set.x2 = a._x.toFixed(1);
          a._leader.set.y2 = a._y.toFixed(1);
        }
      }
    }
  }
}

/** Keep an overlapping callout above the actual open Voice Preview, when it fits. */
function placeCalloutsAboveVoicePreview(callouts, width, height) {
  if (!callouts.length) return;
  const panel = document.getElementById('gev-voice-panel');
  const svg = document.querySelector('.gev-screen-whiteboard-svg');
  if (
    !panel ||
    !svg ||
    panel.hidden ||
    panel.dataset.view !== 'preview' ||
    panel.checkVisibility?.({
      opacityProperty: true,
      visibilityProperty: true,
    }) === false
  )
    return;
  const rect = panel.getBoundingClientRect(),
    bounds = svg.getBoundingClientRect();
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    bounds.width <= 0 ||
    bounds.height <= 0
  )
    return;
  // The overlay uses preserveAspectRatio="none": each axis scales independently.
  const sx = width / bounds.width,
    sy = height / bounds.height;
  const blocked = {
    _x: (rect.left - bounds.left) * sx,
    _y: (rect.top - bounds.top) * sy,
    width: rect.width * sx,
    height: rect.height * sy,
  };
  const intersects = (a, b) =>
    a._x < b._x + b.width &&
    a._x + a.width > b._x &&
    a._y < b._y + b.height &&
    a._y + a.height > b._y;
  for (const callout of callouts) {
    if (!intersects(callout, blocked) || callout.width > width - 16) continue;
    const candidate = {
      _x: Math.max(8, Math.min(callout._x, width - callout.width - 8)),
      _y: blocked._y - callout.height - 8,
      width: callout.width,
      height: callout.height,
    };
    if (
      candidate._y < 8 ||
      candidate._y + candidate.height > height - 8 ||
      callouts.some(
        (other) => other !== callout && intersects(candidate, other),
      )
    )
      continue;
    positionCallout(callout, candidate._x, candidate._y, false);
    if (callout._leader) {
      callout._leader.set.x2 = candidate._x.toFixed(1);
      callout._leader.set.y2 = (candidate._y + candidate.height).toFixed(1);
    }
  }
}

/** Record the arrowhead marker for a color, unless one is already defined. */
function ensureArrowMarker(markers, key, c) {
  if (!markers.has(key)) markers.set(key, c);
}
