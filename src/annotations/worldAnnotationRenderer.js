import { recordWorkSlice } from '../sources/phaseTiming.js';
import { ringCentroid } from '../sources/featureGeometry.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { drawOf, frameOf } from '../render/rendererOf.js';
import { updateFrameNow } from '../renderGovernor.js';

/** The annotations' flowing dashes run on their own update frames. */
const annotationsFlowNow = () => updateFrameNow('annotations');
import { hexColor, withAlpha } from '../render/color.js';
import { heightsOf } from '../queries/heights.js';
import { ANNOTATION_CASING_CSS, MARK_COLOR_CSS } from './annotationPalette.js';
import { hypot2 } from '../geo/vector.js';
import { reachRing } from '../data/reachArea.js';

/**
 * World-space annotation renderer: the hybrid renderer's draped area
 * footprints and routes.
 *
 * Draws annotations through the renderer's draw port, anchored to lon/lat.
 * Because they live in the 3D scene they track the camera, sit at the right
 * depth, and are occluded by the photoreal buildings the way a real marker
 * would be.
 *
 * Ground geometry (areas, routes) drapes onto 3D tiles and terrain alike
 * (`clampTo: 'both'`), so marks sit on the surface, not at sea level. Sets
 * are non-pickable (`pickable: false`) so entities and open-globe click-away
 * underneath large draped polygons behave naturally while screen callout pills
 * own mark selection.
 *
 * Fades and selection emphasis follow the mark's state: the engine calls
 * `sync` as it changes, and each mark's items take their new colours where
 * they are.
 *
 * Each mark draws into sets of its own, so adding or removing one leaves
 * the others' geometry alone.
 *
 * Renderer contract (shared with the screen-space renderer):
 *   add(anno) / remove(anno) / sync(map) / destroy()
 */

/** Each palette colour as a renderer colour, derived from the canonical palette. */
const PALETTE = Object.fromEntries(
  Object.entries(MARK_COLOR_CSS).map(([key, css]) => [key, hexColor(css)]),
);
/** Dark optical casing laid beneath 3D perimeters and routes for terrain contrast. */
const CASING = hexColor(ANNOTATION_CASING_CSS);

/** Terrain and 3D tiles both, so a keyless boot (globe imagery, no tiles) drapes too. */
const CLAMP_TO = 'both';

const prefersReducedMotion = () =>
  Boolean(
    globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')
      ?.matches,
  );

/**
 * Each renderer's sets have ids of their own, unique across copies of this
 * module on one viewer too.
 */
let rendererSeq = 0;
const MODULE_TOKEN = Math.random().toString(36).slice(2, 8);

export function createWorldAnnotationRenderer(viewer) {
  const draw = drawOf(viewer);
  const instance = `${MODULE_TOKEN}${(rendererSeq += 1)}`;
  let markSeq = 0;
  // Every mark with sets on the globe, so sync() can take a hidden one out.
  const drawn = new Set();
  const pendingGround = new Map();
  const groundQueue = [];
  let offGroundFrame = null;
  let destroyed = false;
  const requestRender = () => frameOf(viewer).requestRender('annotations');

  function sampleBuilding(anno, options) {
    pendingGround.get(anno)?.finish('cancelled');
    return new Promise((resolve, reject) => {
      const queuedAt = performance.now();
      // The 2 s budget starts when this task reaches the head of the queue, so
      // waiting behind other buildings on a slow device never spends it.
      let started = null;
      const workTrace = options.workTrace;
      if (workTrace) workTrace.samplerStart = queuedAt;
      let groundDetailSlots = 0;
      let groundDetailReady = true;
      if (workTrace) {
        try {
          workTrace.groundDetailDropped = 0;
        } catch {
          groundDetailReady = false;
        }
      }
      const task = {
        anno,
        points: groundProbePositions(anno.ring),
        samples: [],
        index: 0,
      };
      const timing = {
        workMs: 0,
        maxSliceMs: 0,
        lastSliceMs: 0,
        probes: 0,
        queuedMs: 0,
        deadlineMs: null,
      };
      task.current = () =>
        !destroyed &&
        !options.signal?.aborted &&
        pendingGround.get(anno) === task &&
        (options.isCurrent?.() ?? true);
      task.begin = () => {
        if (started !== null) return;
        started = performance.now();
        timing.queuedMs = started - queuedAt;
        timing.deadlineMs = started + 2000;
        if (workTrace) workTrace.samplerHeadAt = started;
        task.timer = setTimeout(() => task.finish('timeout'), 2000);
        // A task promoted outside a frame (its predecessor timed out or was
        // cancelled) still needs frames in request-render mode.
        try {
          requestRender();
        } catch {
          /* the enqueue path reports render failures */
        }
      };
      task.finish = (status, error) => {
        if (pendingGround.get(anno) !== task) return;
        pendingGround.delete(anno);
        const position = groundQueue.indexOf(task);
        groundQueue.splice(position, 1);
        clearTimeout(task.timer);
        if (position === 0) groundQueue[0]?.begin();
        options.signal?.removeEventListener('abort', task.abort);
        if (!groundQueue.length && offGroundFrame) {
          offGroundFrame();
          offGroundFrame = null;
        }
        timing.elapsedMs = performance.now() - (started ?? queuedAt);
        if (workTrace) {
          workTrace.probes = timing.probes;
          workTrace.samplerStatus = status;
        }
        if (error) reject(error);
        else resolve({ status, timing });
      };
      task.abort = () => task.finish('cancelled');
      task.step = () => {
        const workStart = workTrace ? performance.now() : 0;
        // Nested call/commit wall-time only; the original parent remains the gate.
        const detail =
          workTrace && groundDetailSlots++ < 8
            ? {
                index: task.index,
                status: groundDetailReady ? 'recorded' : 'missing',
                clampStart: null,
                clampEnd: null,
                clampResult: 'not-run',
                commitStart: null,
                commitEnd: null,
                commitStatus: 'not-run',
              }
            : undefined;
        const note = detail
          ? (key) => {
              try {
                const at = performance.now();
                if (Number.isFinite(at)) detail[key] = at;
                else detail.status = 'missing';
              } catch {
                detail.status = 'missing';
              }
            }
          : null;
        if (workTrace && !detail) {
          try {
            workTrace.groundDetailDropped += 1;
          } catch {
            // Missing attribution must not change the sampler outcome.
          }
        }
        try {
          if (!task.current()) return task.finish('cancelled');
          if (performance.now() - started >= 2000)
            return task.finish('timeout');
          const sliceStart = performance.now();
          let error;
          try {
            // Without depth support the surface answers nothing: the
            // probes are skipped, and the fallback height is taken.
            if (heightsOf(viewer).supported().surface) {
              const [lon, lat] = task.points[task.index++];
              timing.probes += 1;
              try {
                let h;
                note?.('clampStart');
                try {
                  // The surface under the probe: the drawn tiles or terrain,
                  // never a mark (no draw set is in height queries).
                  h = heightsOf(viewer).now({ lon, lat });
                  if (detail)
                    detail.clampResult = Number.isFinite(h) ? 'hit' : 'missed';
                } finally {
                  note?.('clampEnd');
                }
                if (Number.isFinite(h) && h > -430 && h < 9000)
                  task.samples.push(h);
              } catch {
                /* surface not ready: preserve the existing sample filter */
              }
            } else task.index = task.points.length;
            if (performance.now() - started >= 2000) {
              task.finish('timeout');
              return;
            }
            if (!task.current()) return task.finish('cancelled');
            if (task.index === task.points.length) {
              if (detail) detail.commitStatus = 'attempted';
              note?.('commitStart');
              task.samples.sort((a, b) => a - b);
              const ground = task.samples.length
                ? task.samples[Math.floor(task.samples.length * 0.3)]
                : null;
              add(anno, {
                sampledGroundHeight: ground,
                isCurrent: task.current,
              });
              if (performance.now() >= timing.deadlineMs) {
                task.finish('timeout');
                remove(anno);
                return;
              }
            }
          } catch (caught) {
            error = caught;
          } finally {
            timing.lastSliceMs = performance.now() - sliceStart;
            timing.workMs += timing.lastSliceMs;
            timing.maxSliceMs = Math.max(timing.maxSliceMs, timing.lastSliceMs);
          }
          if (error) {
            task.finish('failed', error);
            try {
              remove(anno);
            } catch {
              /* retain the original commit error */
            }
          } else if (task.index === task.points.length)
            task.finish('installed');
        } finally {
          // Commit includes sort/selection/add/deadline/finish or rollback,
          // including intervening bookkeeping; it is not exclusive draw cost.
          if (detail?.commitStatus === 'attempted') note('commitEnd');
          if (workTrace)
            recordWorkSlice(
              workTrace,
              'ground-step',
              workStart,
              undefined,
              detail,
            );
        }
      };
      pendingGround.set(anno, task);
      groundQueue.push(task);
      if (groundQueue[0] === task) task.begin();
      options.signal?.addEventListener('abort', task.abort, { once: true });
      if (!task.current()) return task.finish('cancelled');
      try {
        if (!offGroundFrame)
          offGroundFrame = frameOf(viewer).on('postRender', onGroundFrame);
        requestRender();
      } catch (error) {
        task.finish('failed', error);
      }
    });
  }

  function onGroundFrame() {
    // One building probe TOTAL, not one per mark. Other renderers have their own work.
    const task = groundQueue[0];
    try {
      task?.step();
      if (groundQueue.length) requestRender();
    } catch (error) {
      for (const pending of [...groundQueue]) pending.finish('failed', error);
    }
  }
  /**
   * The mark's draw sets, made on first use: shapes (fills, volumes) and
   * lines (outlines, routes).
   */
  function setsOf(anno) {
    if (!anno._draw) {
      markSeq += 1;
      const prefix = `annotations:${instance}:${markSeq}`;
      anno._draw = { prefix, shapes: null, lines: null };
    }
    return anno._draw;
  }

  function setOf(anno, kind) {
    const sets = setsOf(anno);
    if (!sets[kind]) {
      sets[kind] = draw[kind]({
        id: `${sets.prefix}:${kind}`,
        clampTo: CLAMP_TO,
        pickable: false,
        show: !anno.hidden,
        // A route's dashes flow on update frames only, at the annotations'
        // hold rate, while the map draws every frame.
        ...(kind === 'lines' ? { flowClock: annotationsFlowNow } : {}),
      });
    }
    return sets[kind];
  }

  function add(anno, options = {}) {
    // A destroyed renderer draws nothing more.
    if (destroyed) return;
    // Published to the mark BEFORE anything is drawn: a mid-add failure (bad
    // geometry, lost context) must leave the sets that DID land visible to
    // remove(), or the rollback path cannot reach them and they stay on the
    // globe forever.
    drawn.add(anno);

    if (
      anno.ring?.length >= 3 &&
      anno.footprintKind === 'building' &&
      !Object.hasOwn(options, 'sampledGroundHeight')
    ) {
      return sampleBuilding(anno, options);
    }

    const items = itemsOf(anno, options);
    const selected = Boolean(anno.selected);
    const reducedMotion = prefersReducedMotion();
    anno._drawn = { alpha: alphaOf(anno), selected, reducedMotion, items };
    const current = () => options.isCurrent?.() ?? true;
    const building = anno.footprintKind === 'building';
    for (const kind of ['shapes', 'lines']) {
      if (!items[kind].length) {
        // Added again as another kind: what it drew before goes.
        disposeSet(anno, kind);
        continue;
      }
      if (building && !current()) throw new Error('Building install cancelled');
      setOf(anno, kind).set(
        items[kind].map((item) =>
          item(anno._drawn.alpha, selected, reducedMotion),
        ),
      );
      if (building && !current()) {
        clearSets(anno);
        throw new Error('Building install cancelled');
      }
    }
  }

  function disposeSet(anno, kind) {
    const sets = anno?._draw;
    if (!sets?.[kind]) return;
    try {
      sets[kind].dispose();
    } catch {
      /* already gone */
    }
    sets[kind] = null;
  }

  function clearSets(anno) {
    for (const kind of ['shapes', 'lines']) disposeSet(anno, kind);
  }

  function remove(anno) {
    pendingGround.get(anno)?.finish('cancelled');
    drawn.delete(anno);
    clearSets(anno);
    if (anno) {
      anno._draw = null;
      anno._drawn = null;
    }
  }

  /**
   * A hidden mark is taken out whole (its sets hidden), so no fill, line or
   * pick can still show it; a mark whose alpha moved (fading in or out)
   * takes its new colours in place.
   */
  function sync() {
    const reducedMotion = prefersReducedMotion();
    for (const anno of drawn) {
      const sets = anno._draw;
      if (!sets) continue;
      const show = !anno.hidden;
      for (const kind of ['shapes', 'lines'])
        if (sets[kind] && sets[kind].show !== show) sets[kind].show = show;
      const was = anno._drawn;
      const alpha = alphaOf(anno);
      const selected = Boolean(anno.selected);
      if (
        !was ||
        (was.alpha === alpha &&
          was.selected === selected &&
          was.reducedMotion === reducedMotion)
      )
        continue;
      was.alpha = alpha;
      was.selected = selected;
      was.reducedMotion = reducedMotion;
      for (const kind of ['shapes', 'lines'])
        if (sets[kind] && was.items[kind].length)
          sets[kind].upsert(
            was.items[kind].map((item) => item(alpha, selected, reducedMotion)),
          );
    }
  }

  function destroy() {
    destroyed = true;
    for (const task of [...pendingGround.values()]) task.finish('cancelled');
    for (const anno of drawn) {
      clearSets(anno);
      anno._draw = null;
      anno._drawn = null;
    }
    drawn.clear();
  }

  return { add, remove, sync, destroy };
}

/** A mark's alpha as drawn, 0..1. */
const alphaOf = (anno) => Math.max(0, Math.min(1, anno.alpha ?? 1));

/**
 * What a mark draws, as item makers by kind, each taking `(alpha, selected)`:
 * built once per add, called again on each fade or selection step.
 */
function itemsOf(anno, options) {
  const base = PALETTE[anno.color] || PALETTE.primary;
  const shapes = [];
  const lines = [];
  const draped =
    (id, positions, widthPx, style) => (alpha, selected, reducedMotion) => ({
      id,
      positions,
      widthPx: typeof widthPx === 'function' ? widthPx(selected) : widthPx,
      mode: 'draped',
      clampTo: CLAMP_TO,
      style: style(alpha, selected, reducedMotion),
    });
  if (anno.ring?.length >= 3 && anno.footprintKind === 'building') {
    // Single building → calm translucent extruded enclosure around the
    // building, a crisp static decimated wireframe cage, and a dark-cased
    // draped base perimeter.
    const parts =
      Array.isArray(anno.polygons) && anno.polygons.length
        ? anno.polygons
        : [[anno.ring]];
    const groundH =
      options.sampledGroundHeight ??
      (Number.isFinite(anno.anchor.height)
        ? anno.anchor.height - (anno.buildingHeight || 25)
        : 0);
    const baseH = groundH - 3;
    // Clean headroom above the roof without towering over neighboring blocks.
    const topH = groundH + Math.max(18, anno.buildingHeight || 25) + 10;
    const at = (ring) =>
      ring.map(([lon, lat]) => ({ lon, lat, height: baseH }));
    parts.forEach(([outer, ...holes], p) => {
      const buffered = bufferRing(outer, 3);
      // Built once: a fade or selection step only updates colours.
      const volume = { kind: 'polygon', rings: [buffered, ...holes].map(at) };
      shapes.push((alpha, selected) => ({
        id: `volume:${p}`,
        geometry: volume,
        fill: withAlpha(base, (selected ? 0.22 : 0.14) * alpha),
        extrudeHeight: topH,
        height: 'absolute',
      }));
      // Crisp, SIMPLIFIED wireframe cage: the footprint decimated so the
      // extruded outline draws ~14 clean verticals, not one per ring vertex.
      const cage = {
        kind: 'polygon',
        rings: [at(decimateRing(buffered, 14))],
      };
      shapes.push((alpha, selected) => ({
        id: `cage:${p}`,
        geometry: cage,
        outline: withAlpha(base, (selected ? 0.48 : 0.32) * alpha),
        outlineOnly: true,
        extrudeHeight: topH,
        height: 'absolute',
      }));
      [outer, ...holes].forEach((ring, r) => {
        const positions = ecefOf(closedRing(ring));
        lines.push(
          draped(
            `base-casing:${p}:${r}`,
            positions,
            (selected) => (selected ? 5.5 : 4.5),
            (alpha) => ({
              kind: 'solid',
              color: withAlpha(CASING, 0.56 * alpha),
            }),
          ),
          draped(
            `base:${p}:${r}`,
            positions,
            (selected) => (selected ? 3.5 : 2.5),
            (alpha, selected) => ({
              kind: 'solid',
              color: withAlpha(base, (selected ? 1.0 : 0.9) * alpha),
            }),
          ),
        );
      });
    });
  } else if (anno.ring?.length >= 3) {
    // Larger area (district / compound / park / state) → calm static translucent
    // fill draped on the tiles + a dark-cased optical outline so boundaries stay
    // legible over bright rooftops, snow, ocean, and FLIR thermal alike.
    // A flight-time area is drawn as the one circle it is, without the cuts
    // its counting geometry has at the date line and the poles.
    const parts = anno.reach
      ? [[reachRing(anno.reach)]]
      : Array.isArray(anno.polygons) && anno.polygons.length
        ? anno.polygons
        : [[anno.ring]];
    const fillBase = anno.synthesized ? 0.04 : 0.08;
    const fillSelected = anno.synthesized ? 0.08 : 0.14;
    const coreStyle = anno.synthesized
      ? (alpha, selected) => ({
          kind: 'dash',
          color: withAlpha(base, (selected ? 0.98 : 0.85) * alpha),
          length: 14,
        })
      : (alpha, selected) => ({
          kind: 'solid',
          color: withAlpha(base, (selected ? 1.0 : 0.92) * alpha),
        });
    parts.forEach(([outer, ...holes], p) => {
      if (!Array.isArray(outer) || outer.length < 3) return;
      const rings = [outer, ...holes.filter((h) => h?.length >= 3)];
      const area = {
        kind: 'polygon',
        rings: rings.map((ring) => ring.map(([lon, lat]) => ({ lon, lat }))),
      };
      shapes.push((alpha, selected) => ({
        id: `fill:${p}`,
        geometry: area,
        fill: withAlpha(base, (selected ? fillSelected : fillBase) * alpha),
        height: 'clampGround',
        clampTo: CLAMP_TO,
      }));
      rings.forEach((ring, r) => {
        const positions = ecefOf(closedRing(ring));
        lines.push(
          draped(
            `casing:${p}:${r}`,
            positions,
            (selected) => (selected ? 5.5 : 4.5),
            (alpha) => ({
              kind: 'solid',
              color: withAlpha(CASING, 0.64 * alpha),
            }),
          ),
          draped(
            `outline:${p}:${r}`,
            positions,
            (selected) => (selected ? 3.25 : 2.25),
            coreStyle,
          ),
        );
      });
    });
  } else if (
    anno.type === 'route' &&
    Array.isArray(anno.path) &&
    anno.path.length >= 2
  ) {
    // Manual lines and searched waterways render as crisp cased solid strokes;
    // voice-narrated directional routes use a restrained flow cadence.
    const positions = anno.path.map((p) => fromDegrees(p.lon, p.lat, 0));
    if (anno.manual && anno.dashed) {
      // A drawn line that asks to be dashed (a pass's in-view stretch): a
      // thicker cased dash over whatever line runs under it.
      lines.push(
        draped(
          'route-casing',
          positions,
          (selected) => (selected ? 7 : 6),
          (alpha) => ({
            kind: 'solid',
            color: withAlpha(CASING, 0.56 * alpha),
          }),
        ),
        draped(
          'route',
          positions,
          (selected) => (selected ? 5 : 4),
          (alpha, selected) => ({
            kind: 'dash',
            color: withAlpha(base, (selected ? 1.0 : 0.94) * alpha),
            length: 16,
          }),
        ),
      );
    } else if (anno.manual) {
      lines.push(
        draped(
          'route-casing',
          positions,
          (selected) => (selected ? 5.5 : 4.5),
          (alpha) => ({
            kind: 'solid',
            color: withAlpha(CASING, 0.56 * alpha),
          }),
        ),
        draped(
          'route',
          positions,
          (selected) => (selected ? 3.25 : 2.25),
          (alpha, selected) => ({
            kind: 'solid',
            color: withAlpha(base, (selected ? 1.0 : 0.94) * alpha),
          }),
        ),
      );
    } else {
      lines.push(
        draped(
          'route-casing',
          positions,
          (selected) => (selected ? 6.5 : 5.5),
          (alpha) => ({
            kind: 'solid',
            color: withAlpha(CASING, 0.5 * alpha),
          }),
        ),
        draped(
          'route',
          positions,
          (selected) => (selected ? 4.5 : 3.5),
          (alpha, selected, reducedMotion) => ({
            kind: 'flow',
            color: withAlpha(base, (selected ? 1.0 : 0.94) * alpha),
            repeat: 40,
            duty: 0.62,
            speed: reducedMotion ? 0 : 0.25,
          }),
        ),
      );
    }
  }
  return { shapes, lines };
}

/** `[lon, lat]` pairs as ECEF positions on the ellipsoid. */
const ecefOf = (ring) => ring.map(([lon, lat]) => fromDegrees(lon, lat, 0));

/** The ring with its first vertex repeated at the end, so an outline closes. */
function closedRing(ring) {
  const first = ring[0];
  const last = ring[ring.length - 1];
  return first[0] === last[0] && first[1] === last[1] ? ring : [...ring, first];
}

/** Evenly down-sample a [[lon,lat],...] ring to at most n points (keeps shape). */
function decimateRing(ring, n) {
  if (ring.length <= n) return ring;
  const out = [];
  for (let i = 0; i < n; i++) out.push(ring[Math.floor((i * ring.length) / n)]);
  return out;
}

/**
 * The original eight outside-footprint probes. Keep their coordinates and order
 * while scheduling the expensive scene picks across rendered frames.
 */
function groundProbePositions(ring) {
  const { lon: clon, lat: clat } = ringCentroid(ring);
  const latS = 111320;
  const lonS = latS * Math.cos((clat * Math.PI) / 180);
  let maxR = 0;
  for (const [lon, lat] of ring) {
    maxR = Math.max(maxR, hypot2((lon - clon) * lonS, (lat - clat) * latS));
  }
  const out = maxR * 1.5 + 12;
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [0.7, 0.7],
    [-0.7, -0.7],
    [0.7, -0.7],
    [-0.7, 0.7],
  ];
  return dirs.map(([dx, dy]) => {
    const lon = clon + (dx * out) / lonS;
    const lat = clat + (dy * out) / latS;
    return [lon, lat];
  });
}

/**
 * Inflate a [[lon,lat],...] ring outward from its centroid by `meters`, so an
 * extruded building volume encloses the photogrammetry mesh instead of slicing
 * through its edges. Radial buffer — fine for compact building footprints.
 */
function bufferRing(ring, meters) {
  let clon = 0;
  let clat = 0;
  for (const [lon, lat] of ring) {
    clon += lon;
    clat += lat;
  }
  clon /= ring.length;
  clat /= ring.length;
  const latScale = 111320;
  const lonScale = latScale * Math.cos((clat * Math.PI) / 180);
  return ring.map(([lon, lat]) => {
    const dx = (lon - clon) * lonScale;
    const dy = (lat - clat) * latScale;
    const d = hypot2(dx, dy) || 1;
    const k = (d + meters) / d;
    return [clon + (dx * k) / lonScale, clat + (dy * k) / latScale];
  });
}
