/**
 * Manual whiteboard drawing: the scene + DOM half.
 *
 * TOOLS ▸ Draw turns the globe into a whiteboard you draw on by hand: pick a
 * shape (area, line or pin) and a colour, click the vertices on the real world,
 * double-click or press Enter to finish, or click an area's first point again to
 * close it (a rectangle or a freehand outline is
 * dragged instead, and finishes when the button is let go, the camera held
 * still only while the drag lasts), then name, recolour, hide, fly to or
 * remove the shape from its row (drawMarks.js). Each finished shape goes through the
 * SAME `annotationEngine.annotate()` the voice agent uses, with its geometry
 * supplied and `manual: true`, so it renders with the whiteboard look,
 * persists, de-dups, shows up in `.list()`, and clears with the board.
 *
 * Two ownership rules make it safe to share the scene with the layers:
 *
 * - While a session is open the tool HOLDS THE POINTER
 *   (`src/data/inputOwnership.js`), and every ambient selection handler yields,
 *   so a vertex clicked on top of an aircraft or a camera is a vertex and
 *   nothing else. It is one claim consulted by all of them, not a list of
 *   exceptions inside each. Turning Draw on takes the pointer from any tool
 *   holding it; a newer tool taking it turns Draw off.
 * - Cesium's Viewer binds its OWN left click (select the entity under the
 *   pointer) and double click (track it) on the viewer's handler, outside every
 *   layer and therefore outside the shared claim. Both are suppressed for the
 *   session and given back on the way out, and `destroy()` gives back every
 *   listener, the pointer subscriptions, the preview draw sets and the window
 *   handle, so the tool can be turned off or the shell disposed without leaving
 *   anything behind.
 *
 * A vertex carries the height the click landed on — a roof, a hillside — and
 * that height is what the live preview hangs on, so the rubber band follows the
 * surface under the pointer instead of sinking to sea level. The world renderer
 * drapes finished areas and routes onto the surface, so the height is dropped
 * at finish, deliberately and in one place — see `finishSpec` in drawMode.js.
 */
import { pickWorldFromScreen } from './annotationResolver.js';
import {
  claimPointer,
  pointerOwner,
  releasePointer,
} from '../data/inputOwnership.js';
import { inputFor } from '../input/dispatcher.js';
import {
  DRAW_SHAPES,
  MAX_VERTICES,
  MIN_VERTICES,
  addVertex,
  createDrawSession,
  drawHint,
  finishReason,
  finishSpec,
  isDragShape,
  normalizeShape,
  rectangleRing,
  removeLastVertex,
} from './drawMode.js';

import {
  DRAW_COLORS,
  DRAW_COLOR_CSS,
  drawMarkActions,
  drawMarkActionsFor,
  drawMarkFallbackName,
  nextDrawMarkName,
  presentDrawMarks,
} from './drawMarks.js';

import { onLocaleChange, t } from '../i18n/index.js';
import { fromDegrees } from '../geo/index.js';
import { cssColor, withAlpha } from '../render/color.js';
import {
  canvasOf as sceneCanvasOf,
  drawOf,
  findFrame,
  findQuery,
} from '../render/rendererOf.js';
import { hypot2 } from '../geo/vector.js';
/** The longest note a row action leaves under its row, in characters. */
const NOTE_MAX = 200;
/** An action's answer as a row note: trimmed, and cut at a word with an ellipsis. */
function noteText(text) {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  if (trimmed.length <= NOTE_MAX) return trimmed;
  const cut = trimmed.slice(0, NOTE_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > NOTE_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** A click this near an area's first point, in pixels, closes the area. */
const CLOSE_PX = 12;
/** How long after such a click a second one is still its double-click. */
const DOUBLE_CLICK_MS = 500;

/** The id this tool claims the pointer under. */
const DRAW_POINTER_OWNER = 'draw';
/** Each tool's preview sets get their own ids. */
let previewSerial = 0;
/**
 * Preview sets drawn on each viewer by its live tools, so a tool left
 * undestroyed beside its replacement shows up in `diagnostics()`.
 */
const livePreviewSets = new WeakMap();
const countPreviewSets = (viewer, delta) =>
  livePreviewSets.set(viewer, (livePreviewSets.get(viewer) ?? 0) + delta);

const PREVIEW = DRAW_COLOR_CSS;

/**
 * Run the Draw control. Returns a handle with a `destroy()` the application
 * lifetime owns, plus the console/test seam (`window.__gevDrawTool`).
 * The tool hands what the controls show (`{ active, shape, color, hint,
 * marks }`) to `publish`, which the view renders, and answers the controls
 * through the actions it gives `connect`, which returns their disconnect.
 * A row's fly-to is an immediate navigation through `navigation`, like
 * Import's, so Cockpit can refuse it and a running orbit or follow lets go.
 * `markActions` are the application's own buttons on an area's or a line's
 * row (drawMarks.js `drawMarkActions`); a press runs the action with the
 * shape's id, kind, name and geometry (drawMarks.js `drawMarkGeometry`).
 * @param {{viewer: object, annotations: {annotate: Function, clear: Function}, navigation?: object, publish?: Function, connect?: Function, markActions?: object[]}} deps
 * @returns {{destroy: Function}|null}
 */
export function initDrawTool({
  viewer,
  annotations,
  navigation = null,
  publish = () => {},
  connect = () => () => {},
  markActions = [],
}) {
  const rowActions = drawMarkActions(markActions);
  // What a row action said last on each drawn shape: `{ run, busy, text }`.
  const notes = new Map();
  let noteRun = 0;
  // A page without the Draw controls (the Display controls view omitted) has
  // no draw tool.
  if (!viewer || !annotations || !document.getElementById('draw-toggle'))
    return null;

  let active = false;
  let destroyed = false;
  let session = null;
  let shape = 'area';
  let color = 'primary';
  let hint = '';
  let unbindScene = null;
  let lease = null;
  let cursor = null; // last mouse position on the canvas, for the rubber band
  let cursorPoint = null; // the same as lon/lat, for a rectangle's far corner
  // A drag in progress (a rectangle or a freehand stroke): where it was
  // pressed on the canvas, whether it started the shape, and where the last
  // freehand sample was taken. The camera is held still only while it lasts.
  let drag = null;
  let releaseCamera = null;
  // The empty session after an area was closed by a click on its first point:
  // the rest of a double-click there is no point of it.
  let closing = null;
  // Bumped by anything that supersedes an in-flight finish: cancelling, clearing
  // the board, leaving draw mode, teardown. An `annotate()` that resolves after
  // one of those must not write its outcome over the newer state.
  let generation = 0;
  // The shape finished last, `{id, seq, openCard}`: Context opens its card
  // unless a `drawOnce` asked for none.
  let finished = null;
  // A `drawOnce` waiting for its shape: `{resolve, openCard, prior}`.
  let once = null;
  // Every DOM listener this tool adds (the session's keydown), so teardown is
  // one loop rather than a list that can fall out of step with the bindings.
  const domListeners = [];
  const listen = (target, type, listener, options) => {
    target.addEventListener(type, listener, options);
    domListeners.push([target, type, listener, options]);
  };

  // The preview: one dashed rubber band and a dot per vertex, drawn through
  // the renderer's draw port. Both sets live as long as the tool.
  const draw = drawOf(viewer);
  const previewId = `draw-preview:${++previewSerial}`;
  const previewLines = draw.lines({ id: `${previewId}:line` });
  const previewPoints = draw.points({ id: `${previewId}:vertices` });
  countPreviewSets(viewer, 2);
  let previewReleased = false;
  const releasePreview = () => {
    if (previewReleased) return;
    previewReleased = true;
    countPreviewSets(viewer, -2);
    previewLines.dispose();
    previewPoints.dispose();
  };
  /** The canvas the renderer draws in (the viewer's own when none is bound). */
  const canvasOf = () => sceneCanvasOf(viewer);
  const requestRender = () => findFrame(viewer)?.requestRender('draw-preview');
  // Teardown finishes synchronously; `whenSettled()` keeps its promise.
  const attaching = Promise.resolve();

  const present = () => {
    const marks = annotations.list?.() || [];
    // A note goes with its shape.
    for (const id of notes.keys())
      if (!marks.some((mark) => mark.id === id)) notes.delete(id);
    publish({
      active,
      shape,
      color,
      hint,
      totalCount: marks.length,
      marks: presentDrawMarks(marks, rowActions, notes),
      finished,
    });
  };
  /** End a waiting `drawOnce` with the shape's id, or null; its shape and colour come back. */
  const settleOnce = (id) => {
    const pending = once;
    if (!pending) return;
    once = null;
    shape = pending.prior.shape;
    color = pending.prior.color;
    pending.resolve(id);
  };
  // The hint is kept as the call that words it, so a language switch can
  // word it again.
  let hintText = () => '';
  const setHint = (text) => {
    hintText = text;
    hint = text();
    present();
  };
  const offLocale = onLocaleChange(() => {
    if (!destroyed) setHint(hintText);
  });

  // ---- preview ---------------------------------------------------------
  const vertexPositions = () =>
    session.vertices.map((v) => fromDegrees(v.lon, v.lat, v.height || 0));
  /** The rubber band, from the vertices to the pointer (and closed for an area). */
  const syncPreviewLine = () => {
    if (destroyed) return;
    if (!session || session.shape === 'pin') {
      previewLines.clear();
      return;
    }
    let pts;
    if (session.shape === 'rect') {
      const [first, second] = session.vertices;
      const far = cursorPoint ?? second;
      const height = first?.height || 0;
      pts =
        first && far
          ? rectangleRing(first, far).map((v) =>
              fromDegrees(v.lon, v.lat, height),
            )
          : [];
      if (pts.length) pts.push(pts[0]);
    } else if (session.shape === 'free') {
      pts = vertexPositions();
      if (pts.length >= 3) pts.push(pts[0]);
    } else {
      pts = vertexPositions();
      if (cursor) pts.push(cursor);
      if (session.shape === 'area' && pts.length >= 3) pts.push(pts[0]);
    }
    if (pts.length < 2) {
      previewLines.clear();
      return;
    }
    previewLines.upsert([
      {
        id: 'band',
        positions: pts,
        widthPx: 3,
        // Along the ellipsoid between vertices, as the entity polyline was.
        mode: 'geodesic',
        style: {
          kind: 'dash',
          color: withAlpha(cssColor(PREVIEW[color] || PREVIEW.primary), 0.9),
          length: 16,
        },
        // Dashed behind the surface too, as the band in front of it is.
        depthFail: {
          kind: 'dash',
          color: withAlpha(cssColor(PREVIEW.primary), 0.35),
          length: 16,
        },
      },
    ]);
  };
  const syncPreview = () => {
    if (destroyed) return;
    if (!session) {
      previewPoints.clear();
      previewLines.clear();
      setHint(() => drawHint(null));
      requestRender();
      return;
    }
    const stroke = cssColor(PREVIEW[color] || PREVIEW.primary);
    // A freehand stroke's samples get no dots; a rectangle shows its anchor.
    const dots =
      session.shape === 'free'
        ? []
        : session.shape === 'rect'
          ? session.vertices.slice(0, 1)
          : session.vertices;
    previewPoints.set(
      dots.map((v, index) => ({
        id: String(index),
        pos: { lon: v.lon, lat: v.lat, height: v.height || 0 },
        pixelSize: 8,
        color: stroke,
        outlineColor: [0, 0, 0, 0.6],
        outlineWidth: 2,
        disableDepthTest: Number.POSITIVE_INFINITY,
      })),
    );
    syncPreviewLine();
    setHint(() => drawHint(session));
    requestRender();
  };

  // ---- vertices from clicks --------------------------------------------
  const worldAt = (position) => {
    const canvas = canvasOf();
    const w = canvas.clientWidth || canvas.width || 1;
    const h = canvas.clientHeight || canvas.height || 1;
    return pickWorldFromScreen(viewer, position.x / w, position.y / h);
  };
  /** Whether `position` is on the first point of an area that can be closed. */
  const onFirstVertex = (position) => {
    if (session?.shape !== 'area') return false;
    if (session.vertices.length < MIN_VERTICES.area) return false;
    const [first] = session.vertices;
    const at = findQuery(viewer)?.project(
      fromDegrees(first.lon, first.lat, first.height || 0),
    );
    return (
      Boolean(at) && hypot2(at.x - position.x, at.y - position.y) <= CLOSE_PX
    );
  };
  const onClick = (event) => {
    if (!session || destroyed || isDragShape(session.shape)) return;
    if (session === closing) return;
    if (onFirstVertex(event.position)) {
      const finished = finish({ closed: true });
      const after = session;
      closing = after;
      void finished.finally(() => {
        if (closing === after) closing = null;
      });
      return;
    }
    const p = worldAt(event.position);
    if (!p) return;
    const { added, reason } = addVertex(session, p);
    if (added) {
      syncPreview();
      return;
    }
    // A click that changed nothing still deserves an answer when the reason is
    // a limit rather than the harmless tail of a double-click.
    if (reason === 'full')
      setHint(() =>
        t(
          'That shape already has {count} points — finish it or press Backspace.',
          { count: MAX_VERTICES },
        ),
      );
    else if (reason === 'invalid')
      setHint(() => t('That point is off the globe — click on the world.'));
  };
  const onMove = (event) => {
    if (!session || session.shape === 'pin' || destroyed) return;
    // The click's own position is sensor-corrected; the rubber band must
    // follow the same point the click would place.
    const p = worldAt(event.pickPosition ?? event.endPosition);
    // Over the first point the band shows the area closed, as a click makes it.
    cursor =
      p && !onFirstVertex(event.pickPosition ?? event.endPosition)
        ? fromDegrees(p.lon, p.lat, p.height || 0)
        : null;
    cursorPoint = p;
    if (session.shape === 'free') {
      // A sample every few pixels while the button is down.
      if (!drag || !p || !farOnScreen(drag.lastAt, event.endPosition, 3))
        return;
      if (addVertex(session, p).added) {
        drag.lastAt = event.endPosition;
        setHint(() => drawHint(session));
      }
    }
    syncPreviewLine();
    requestRender();
  };

  // ---- drag shapes: a rectangle or a freehand stroke ------------------
  const farOnScreen = (a, b, px) =>
    Boolean(a && b) && hypot2(a.x - b.x, a.y - b.y) >= px;
  const holdCamera = () => {
    releaseCamera ??= inputFor(viewer).suspendCamera('draw');
  };
  const letCameraGo = () => {
    releaseCamera?.();
    releaseCamera = null;
  };
  const endDrag = () => {
    drag = null;
    letCameraGo();
  };
  const onDown = (event) => {
    if (!session || destroyed || !isDragShape(session.shape)) return;
    // A release the map never reports (one with a modifier key held) leaves
    // the last drag open: this press closes it. A freehand stroke finishes
    // as drawn; a rectangle keeps its first corner and takes this press as
    // the opposite one.
    if (drag) {
      endDrag();
      if (session.shape === 'free') void finish();
    }
    const p = worldAt(event.position);
    if (!p) {
      setHint(() => t('That point is off the globe — click on the world.'));
      return;
    }
    // A rectangle's first press sets its anchor; a second press (after a
    // click) is its opposite corner.
    const first = !session.vertices.length;
    if (session.shape === 'free') {
      session = createDrawSession('free');
      addVertex(session, p);
    } else if (first) addVertex(session, p);
    drag = { at: event.position, lastAt: event.position, first };
    cursorPoint = p;
    holdCamera();
    syncPreview();
  };
  const onUp = (event) => {
    if (!drag || !session || destroyed) return;
    const pressed = drag;
    endDrag();
    if (session.shape === 'rect') {
      // A press and release on one spot sets the first corner; the next
      // click sets the opposite one.
      if (pressed.first && !farOnScreen(pressed.at, event.position, 5)) {
        syncPreview();
        return;
      }
      const p = worldAt(event.position) ?? cursorPoint;
      if (p) addVertex(session, p);
    }
    cursorPoint = null;
    void finish();
  };

  // ---- finish / cancel -------------------------------------------------
  const finish = async ({ closed = false } = {}) => {
    if (destroyed || !session) return null;
    const reason = finishReason(session);
    if (reason !== 'ok') {
      // 'too-few' is just "keep clicking" and the hint already says so;
      // a degenerate or off-globe shape needs to be told why it was refused.
      if (reason !== 'too-few') setHint(() => drawHint(session));
      return null;
    }
    const spec = finishSpec(session, { color });
    if (!spec) return null;
    // "Area 3": renamed in its card or row.
    spec.label = nextDrawMarkName(spec.type, annotations.list?.() || []);
    // Start a fresh session BEFORE awaiting, so a second Enter or the second
    // half of a double-click cannot submit the same shape twice.
    session = createDrawSession(shape);
    cursor = null;
    syncPreview();
    const attempt = generation;
    try {
      const result = await annotations.annotate([spec], {
        persist: true,
        flyTo: false,
      });
      if (destroyed || attempt !== generation) return result;
      const id =
        result?.drawn === 0
          ? null
          : (result?.results?.find((entry) => entry?.ok && entry.id)?.id ??
            null);
      if (!id) {
        // Draw stays on to try again, and a `drawOnce` keeps waiting.
        setHint(() => t('That shape could not be placed.'));
        return result;
      }
      finished = {
        id,
        seq: (finished?.seq ?? 0) + 1,
        openCard: once ? once.openCard : true,
      };
      settleOnce(id);
      if (closed && closing === session) {
        // The second half of a double-click there is still the drawing's, not
        // a pick of whatever lies under it.
        present();
        await new Promise((resolve) => setTimeout(resolve, DOUBLE_CLICK_MS));
        if (destroyed || attempt !== generation) return result;
      }
      // One shape per press of Draw.
      setActive(false);
      return result;
    } catch (error) {
      if (destroyed || attempt !== generation) return null;
      setHint(() =>
        t('Could not place the shape: {error}', {
          error: error?.message || error,
        }),
      );
      return null;
    }
  };
  const cancel = () => {
    if (!session) return;
    generation += 1;
    endDrag();
    session = createDrawSession(shape);
    cursor = null;
    cursorPoint = null;
    syncPreview();
  };
  /** Wipe the board: the shape in progress AND every mark already placed. */
  const clearAll = () => {
    generation += 1;
    cursor = null;
    if (session) session = createDrawSession(shape);
    annotations.clear();
    syncPreview();
    // A shape asked for once is not coming: the board it was for is gone.
    if (once) setActive(false);
    if (!destroyed && !active) setHint(() => t('Board cleared.'));
  };

  /**
   * Draw one shape for another feature (an area for Recent Imagery): Draw
   * turns on with `shape` and `color`, and resolves to the new mark's id once
   * one shape is finished, or null when Draw goes off first (Esc, its
   * toggle, another tool taking the pointer, Clear, teardown). A shape the
   * board refuses keeps it waiting. The shape and colour chosen before come
   * back after; the card opens only with `openCard`. A newer call ends an
   * older one with null.
   * @param {{shape?: string, color?: string, openCard?: boolean}} [options]
   * @returns {Promise<string|null>}
   */
  function drawOnce({ shape: next, color: nextColor, openCard = false } = {}) {
    if (destroyed) return Promise.resolve(null);
    settleOnce(null);
    const prior = { shape, color };
    return new Promise((resolve) => {
      once = { resolve, openCard: Boolean(openCard), prior };
      if (DRAW_COLORS.includes(nextColor)) color = nextColor;
      if (next) chooseShape(next);
      if (!active && !setActive(true)) settleOnce(null);
      present();
    });
  }

  // ---- keys: only while drawing, never while typing in another field ----
  const typingElsewhere = (event) => {
    const t = event.target;
    if (!t) return false;
    return (
      t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable
    );
  };
  /**
   * Enter is the finish key, but on a focused control Enter means "press this
   * control". Keyboard-focusing a shape button and pressing Enter must pick
   * that shape, not finish the one drawn — so the finish key is only taken
   * from the canvas or the page body.
   */
  const enterBelongsToDrawing = (event) => {
    const t = event.target;
    if (!t) return true;
    if (
      typeof t.closest === 'function' &&
      t.closest('button, a, select, [role="button"], [role="radio"]')
    )
      return false;
    return t === document.body || t === canvasOf() || t.tagName === 'CANVAS';
  };
  const onKey = (event) => {
    if (!active || destroyed || typingElsewhere(event)) return;
    // Keys on a shape's own controls in Context are theirs (Esc closes a
    // colour picker there), not the drawing's.
    if (event.target?.closest?.('.drawn-shape-controls')) return;
    // Enter goes to finish() once a shape has been started; finish() owns the
    // decision and says WHY it refused. Swallowing the key on a degenerate
    // shape left the person pressing Enter at a silent panel. A focused button
    // keeps its own Enter — see enterBelongsToDrawing.
    if (event.key === 'Enter') {
      if (session?.vertices?.length && enterBelongsToDrawing(event)) {
        event.preventDefault();
        void finish();
      }
      return;
    }
    if (event.key === 'Escape') {
      // A control that takes its own Esc (an open colour bubble) keeps it.
      if (event.target?.closest?.('[data-owns-escape]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (session?.vertices.length) cancel();
      else setActive(false);
      return;
    }
    if (event.key === 'Backspace') {
      if (!isDragShape(session?.shape) && removeLastVertex(session)) {
        event.preventDefault();
        syncPreview();
      }
    }
  };

  // ---- mode on / off -----------------------------------------------------
  function setActive(next) {
    if (destroyed || next === active) return active;
    if (next) {
      // The newest claim takes over: a tool holding the pointer is told and
      // turns itself off, and a newer one turns Draw off as if the person had.
      const claimed = claimPointer(DRAW_POINTER_OWNER, {
        onLost: () => {
          if (lease === claimed) setActive(false);
        },
      });
      if (!claimed) return active;
      lease = claimed;
    }
    active = next;
    present();
    document.body.classList.toggle('gev-drawing', active);
    if (active) {
      session = createDrawSession(shape);
      bindSceneHandler();
      syncPreview();
    } else {
      // Off before a shape (Esc, the toggle, another tool): no shape.
      settleOnce(null);
      generation += 1;
      endDrag();
      session = null;
      cursor = null;
      cursorPoint = null;
      releaseSceneHandler();
      releasePointer(lease);
      lease = null;
      syncPreview();
    }
    return active;
  }

  function bindSceneHandler() {
    if (unbindScene) return;
    const input = inputFor(viewer);
    const held = { lease: () => lease };
    const offs = [
      input.onPointer('click', onClick, held),
      input.onPointer('down', onDown, held),
      input.onPointer('move', onMove, held),
      input.onPointer('up', onUp, held),
      input.onPointer(
        'dblclick',
        () => {
          if (session && !isDragShape(session.shape)) void finish();
        },
        held,
      ),
      // Cesium's Viewer binds BOTH stock click actions on its own handler: the
      // single click picks an entity into `viewer.selectedEntity`, the double
      // click tracks it. Neither goes through a layer, so neither yields to the
      // shared pointer claim — they are suppressed for the session and given
      // back on the way out. Suppressing the single click is what stops a
      // vertex placed on a contact from also selecting it.
      input.suppressStockClicks(),
    ];
    unbindScene = () => offs.forEach((off) => off());
    listen(document, 'keydown', onKey, true);
  }

  function releaseSceneHandler() {
    unbindScene?.();
    unbindScene = null;
    // Drop the keydown listener bound alongside the pointer subscriptions.
    for (let i = domListeners.length - 1; i >= 0; i -= 1) {
      const [target, type, listener, options] = domListeners[i];
      if (listener !== onKey) continue;
      target.removeEventListener(type, listener, options);
      domListeners.splice(i, 1);
    }
  }

  /**
   * Frame one drawn shape: an immediate navigation, so Cockpit can refuse it
   * and the current orbit, follow or track lets go first.
   */
  function flyToMark(id) {
    if (typeof navigation?.runImmediateNavigation === 'function')
      return (
        navigation.runImmediateNavigation('drawing', () =>
          annotations.frame?.(id),
        ) !== false
      );
    return annotations.frame?.(id) ?? false;
  }

  /**
   * Run the application's row action `actionId` on drawn shape `id`, if the
   * shape is still on the board and still offered it. Returns whether it ran.
   * What the action returns, or resolves to, is the row's note (a measurement,
   * "saved"): the row is busy until it settles, a newer press or the shape's
   * removal makes a late answer moot, and a failure clears the note, so an
   * action words its own refusals and resolves with them.
   */
  function runMarkAction(id, actionId) {
    const mark = (annotations.list?.() || []).find(
      (entry) => entry.id === id && entry.manual === true,
    );
    const offer = drawMarkActionsFor(mark, rowActions);
    const action = offer.actions.find((entry) => entry.id === actionId);
    if (!action || notes.get(mark.id)?.busy) return false;
    const run = ++noteRun;
    const settle = (text) => {
      if (destroyed || notes.get(mark.id)?.run !== run) return;
      notes.set(mark.id, {
        run,
        busy: false,
        text: noteText(text),
      });
      present();
    };
    const fail = (error) => {
      console.warn(`[draw] ${actionId} failed`, error);
      settle('');
    };
    notes.set(mark.id, { run, busy: true, text: '' });
    let answer;
    try {
      answer = action.run({
        id: mark.id,
        shape: offer.shape,
        name: mark.name || '',
        title: mark.name || drawMarkFallbackName(mark),
        geometry: offer.geometry,
      });
    } catch (error) {
      fail(error);
      return false;
    }
    if (typeof answer?.then === 'function') {
      present();
      Promise.resolve(answer).then(settle, fail);
    } else settle(answer);
    return true;
  }

  /** Draw `next` from now on; an open shape starts over in it. */
  function chooseShape(next) {
    shape = normalizeShape(next);
    present();
    if (active) {
      generation += 1;
      endDrag();
      session = createDrawSession(shape);
      cursor = null;
      cursorPoint = null;
      syncPreview();
    }
  }
  const disconnect = connect({
    toggleDraw: () => setActive(!active),
    setDrawShape: chooseShape,
    setDrawColor: (value) => {
      color = DRAW_COLORS.includes(value) ? value : 'primary';
      present();
      syncPreview();
    },
    // A cleared name is a numbered one again ("Line 2"), never a bare kind.
    renameDrawMark: (id, name) => {
      const marks = annotations.list?.() || [];
      const mark = marks.find((each) => each.id === id);
      const typed = String(name ?? '').trim();
      annotations.restyle?.(id, {
        name:
          typed || !mark
            ? typed
            : nextDrawMarkName(
                mark.type,
                marks.filter((each) => each !== mark),
              ),
      });
    },
    recolorDrawMark: (id, next) => annotations.restyle?.(id, { color: next }),
    setDrawMarkReach: (id, by) => annotations.restyle?.(id, { reachBy: by }),
    toggleDrawMark: (id) => {
      const mark = annotations.list?.().find((entry) => entry.id === id);
      if (mark) annotations.setHidden?.(id, !mark.hidden);
    },
    flyToDrawMark: flyToMark,
    removeDrawMark: (id) => annotations.remove?.(id),
    runDrawMarkAction: runMarkAction,
    drawOnce,
  });
  // The rows follow the board: a shape drawn, renamed, hidden or removed
  // here, by voice or by a clear.
  const offBoard =
    annotations.onChange?.(() => {
      if (!destroyed) present();
    }) || (() => {});
  setHint(() => drawHint(null));

  const api = {
    get active() {
      return active;
    },
    get shape() {
      return shape;
    },
    get session() {
      return session;
    },
    setActive,
    setShape: chooseShape,
    drawOnce,
    /** The hand-drawn marks the list shows, as its rows. */
    marks: () =>
      presentDrawMarks(annotations.list?.() || [], rowActions, notes),
    setColor(next) {
      color = DRAW_COLORS.includes(next) ? next : 'primary';
      present();
      syncPreview();
    },
    flyToMark,
    runMarkAction,
    /** Test seam: add a vertex from lon/lat as if it had been clicked. */
    addVertex(lon, lat, height = 0) {
      if (!session) return false;
      const r = addVertex(session, { lon, lat, height });
      if (r.added) syncPreview();
      return r.added;
    },
    finish,
    cancel,
    clearAll,
    shapes: DRAW_SHAPES,
    /** What this tool currently holds — for teardown and leak assertions. */
    diagnostics() {
      return {
        active,
        destroyed,
        sceneHandler: Boolean(unbindScene),
        domListeners: domListeners.length,
        // Every live tool's on this viewer: 2 while one tool lives.
        previewSets: livePreviewSets.get(viewer) ?? 0,
        previewItems: previewReleased
          ? 0
          : previewLines.size() + previewPoints.size(),
        pointerOwner: pointerOwner(),
        // The viewer's own select and follow, which the input port runs: off
        // while a session is open, back on after it closes.
        stockSingleClick: inputFor(viewer).stockEnabled('select'),
        stockDoubleClick: inputFor(viewer).stockEnabled('dblclickFollow'),
        cameraHeld: Boolean(releaseCamera),
      };
    },
    /** Resolves once every deferred teardown step has run. */
    whenSettled() {
      return attaching;
    },
    destroy() {
      if (destroyed) return attaching;
      // Supersede any finish still in flight before anything is torn down.
      generation += 1;
      if (active) setActive(false);
      endDrag();
      destroyed = true;
      offLocale();
      offBoard();
      disconnect();
      releaseSceneHandler();
      releasePointer(lease);
      lease = null;
      for (const [target, type, listener, options] of domListeners.splice(0)) {
        target.removeEventListener(type, listener, options);
      }
      releasePreview();
      document.body.classList.remove('gev-drawing');
      hint = '';
      present();
      if (window.__gevDrawTool === api) delete window.__gevDrawTool;
      return attaching;
    },
  };
  window.__gevDrawTool = api;
  return api;
}
