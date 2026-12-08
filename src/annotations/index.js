import { createAnnotationEngine } from './annotationEngine.js';
import { createHybridAnnotationRenderer } from './hybridAnnotationRenderer.js';
import { annotationColorCss } from './annotationPalette.js';
import { isPointerFree } from '../data/inputOwnership.js';
import { useScreenAnnotationsStore } from '../ui/stores/screenAnnotations.js';
import { applicationPinia } from '../ui/vueRuntime.js';
import { DRAW_MARK_DETAILS_EVENT } from '../ui/contextEvents.js';

const UNDO_WINDOW_MS = 5000;

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (target.closest?.('[contenteditable="true"], [role="textbox"]'))
    return true;
  return false;
}

/**
 * A click on a mark's label: it selects the mark, and on a shape the person
 * drew it also opens the shape's card in Context, as Draw's details button
 * does.
 * @param {{select?: (id: string) => boolean, list: () => object[]}|null} engine
 * @param {string} id
 * @param {Document|undefined} [doc]
 */
export function selectMarkFromLabel(engine, id, doc = globalThis.document) {
  if (!engine?.select?.(id)) return;
  if (engine.list().some((mark) => mark.id === id && mark.manual === true))
    doc?.dispatchEvent?.(
      new CustomEvent(DRAW_MARK_DETAILS_EVENT, { detail: { id } }),
    );
}

/**
 * What the annotation pill by the search bar shows for the visible marks:
 * the transient search outline (Keep or Dismiss), and how many outlines
 * from search or voice are kept, in the last one's colour. Shapes drawn by
 * hand are not counted: Context lists them (Inspect's Drawn shapes).
 * @param {object[]} visible The board's marks that are not hidden.
 */
export function annotationPill(visible) {
  let transientMark = null;
  let keptCount = 0;
  let keptColorCss = annotationColorCss('primary');
  for (const anno of visible) {
    if (anno.transient) {
      transientMark = {
        id: anno.id,
        label: anno.label || '',
        colorCss: annotationColorCss(anno.color),
      };
    } else if (!anno.manual) {
      keptCount += 1;
      keptColorCss = annotationColorCss(anno.color);
    }
  }
  return {
    totalCount: keptCount + (transientMark ? 1 : 0),
    keptCount,
    keptColorCss,
    transientMark,
  };
}

/**
 * Create the map-annotation engine over the hybrid renderer (world-space footprints,
 * screen-space callouts) and expose it as `window.__gevAnnotations`.
 *
 * Also publishes the zero-bloat annotation status pill (Keep / Clear / 5s Undo)
 * to `useScreenAnnotationsStore` and wires keyboard shortcuts (`Escape` deselect,
 * `Delete`/`Backspace` remove selected, `Shift+Escape` clear all, `K` keep).
 */
export function initAnnotations({
  viewer,
  tileset = null,
  placeSearch,
  resolver,
}) {
  // World-space footprint draping; clamped marks can use the photoreal tiles.
  if (tileset) tileset.enableCollision = true;
  let engine = null;
  const renderer = createHybridAnnotationRenderer(viewer, {
    screen: {
      onSelectMark: (id) => selectMarkFromLabel(engine, id),
    },
  });
  engine = createAnnotationEngine({
    viewer,
    renderer,
    placeSearch,
    resolveTarget: resolver?.resolveAnnotationTarget,
  });

  const store = useScreenAnnotationsStore(applicationPinia());
  let undoTimer = null;
  let undoPaused = false;
  let lastTransientId = null;

  const stopUndoTimer = () => {
    if (undoTimer != null) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
  };
  const armUndoTimer = () => {
    stopUndoTimer();
    if (undoPaused || engine.count() > 0 || engine.undoCount() === 0) return;
    undoTimer = setTimeout(() => {
      undoTimer = null;
      engine.clearUndo();
    }, UNDO_WINDOW_MS);
  };

  const publishHud = () => {
    const visible = engine.list().filter((anno) => !anno.hidden);
    const pill = annotationPill(visible);
    lastTransientId = pill.transientMark?.id ?? null;
    const undoCount = visible.length === 0 ? engine.undoCount() : 0;
    if (undoCount > 0) armUndoTimer();
    else stopUndoTimer();
    store.publishHud({
      ...pill,
      selectedId: engine.getSelectedId(),
      undoCount,
    });
  };

  store.connectHudActions({
    keep: (id) => {
      if (id) engine.keep(id);
    },
    dismissTransient: (id) => {
      if (id) engine.remove(id);
    },
    clearAll: () => {
      engine.clear();
    },
    undoClear: () => {
      stopUndoTimer();
      engine.undoClear();
    },
    removeSelected: () => {
      const id = engine.getSelectedId();
      if (id) engine.remove(id);
    },
    pauseUndoTimer: () => {
      undoPaused = true;
      stopUndoTimer();
    },
    resumeUndoTimer: () => {
      undoPaused = false;
      armUndoTimer();
    },
  });

  const offChange = engine.onChange(publishHud);
  publishHud();

  const onKeydown = (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (isEditableTarget(event.target)) return;
    if (event.target?.closest?.('dialog, [role="dialog"]')) return;

    if (
      event.key === 'Escape' &&
      event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      if (engine.count() > 0) {
        event.preventDefault();
        engine.clear();
      }
      return;
    }

    if (
      event.key === 'Escape' &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      if (isPointerFree() && engine.getSelectedId() != null) {
        event.preventDefault();
        engine.deselect();
      }
      return;
    }

    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const id = engine.getSelectedId();
      if (id != null && isPointerFree()) {
        event.preventDefault();
        engine.remove(id);
      }
      return;
    }

    if (
      (event.key === 'k' || event.key === 'K') &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      if (lastTransientId && isPointerFree()) {
        event.preventDefault();
        engine.keep(lastTransientId);
      }
    }
  };
  const doc = typeof document !== 'undefined' ? document : null;
  doc?.addEventListener?.('keydown', onKeydown);

  const rawDestroy = engine.destroy;
  engine.destroy = () => {
    stopUndoTimer();
    offChange();
    doc?.removeEventListener?.('keydown', onKeydown);
    store.connectHudActions(null);
    store.publishHud(null);
    rawDestroy();
  };

  window.__gevAnnotations = engine;
  return engine;
}
