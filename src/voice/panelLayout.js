import { nextTick } from 'vue';
import { prefersReducedMotion } from '../reducedMotion.js';
import { ASSISTANT_SHEET_MEDIA_QUERY } from '../ui/panelRailGeometry.js';

// The last height each dock root showed, so the next panel can grow from it.
const handoffs = new WeakMap();

/** Where a floating panel was left, kept in this browser. */
export const PANEL_OFFSET_KEY = 'gev.assistant.panelOffset';
/** How far a press moves before it tears the panel off. */
export const DRAG_THRESHOLD_PX = 6;
/** The gap kept between a panel and the viewport's edges. */
const EDGE = 8;
/** The gap between a docked panel and what it sits above or beside. */
const GAP = 16;
const SNAP_MS = 240;
const EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
// Controls in a header take their own presses; they never start a drag.
const NOT_A_HANDLE =
  'button, a, input, select, textarea, summary, label, [role="tab"], [contenteditable]';
// What sits on the start side of the screen: the left panel stack (its rail
// and open drawers) and the Data Layers drawer.
const START_SIDE = '#left-panel-stack > *, #data-panel';
// The intelligence HUD's bottom readouts, which a docked panel sits above.
const HUD_READOUTS =
  '#intel-hud .hud-bottom-left, #intel-hud .hud-bottom-right, #intel-hud .hud-bottom-bar';

function readOffset(storage) {
  try {
    const stored = JSON.parse(storage?.getItem(PANEL_OFFSET_KEY) ?? 'null');
    return Number.isFinite(stored?.x) && Number.isFinite(stored?.y)
      ? { x: stored.x, y: stored.y }
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether the voice and chat panels are docked at the bottom-start corner or
 * float where the person dragged them. The two panels share one placement,
 * so a panel opened after the other takes the same spot. A floating offset
 * is `{x, y}`: from the viewport's start edge to the panel's start edge, and
 * from the viewport's bottom to the panel's bottom. None means docked.
 * @param {object} options
 * @param {object} options.ui The voice control presenter.
 * @param {Storage|null} [options.storage]
 */
export function createAssistantPanelPlacement({
  ui,
  storage = globalThis.localStorage ?? null,
}) {
  let offset = readOffset(storage);
  const listeners = new Set();
  const publish = (patch) => ui?.update?.('placement', patch);
  publish({ floating: Boolean(offset), dragging: false });
  const placement = {
    /** The floating offset, or null while docked. */
    get offset() {
      return offset;
    },
    get floating() {
      return Boolean(offset);
    },
    /**
     * Float the panels at `next` (null docks them). `persist: false` moves
     * them without saving (a drag in progress); `snap` eases the move.
     */
    set(next, { persist = true, snap = false } = {}) {
      offset =
        next && Number.isFinite(next.x) && Number.isFinite(next.y)
          ? { x: Math.round(next.x), y: Math.round(next.y) }
          : null;
      if (persist)
        try {
          if (offset)
            storage?.setItem(PANEL_OFFSET_KEY, JSON.stringify(offset));
          else storage?.removeItem(PANEL_OFFSET_KEY);
        } catch {
          /* Storage is optional. */
        }
      publish({ floating: Boolean(offset) });
      for (const listener of [...listeners]) listener({ snap });
    },
    /** Return the panels to the bottom-start corner. */
    dock() {
      placement.set(null, { snap: true });
    },
    setDragging(dragging) {
      publish({ dragging: Boolean(dragging) });
    },
    /** @returns {() => void} */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      listeners.clear();
    },
  };
  return placement;
}

/**
 * Place an assistant panel after it renders: on phones a sheet above the
 * command dock; on wider screens docked at the bottom-start corner, beside
 * the panels on that side and above the HUD readouts, or floating where it
 * was dragged. With `handle`, a press on that header drags the panel.
 * @param {object} options
 * @param {object} options.ui The voice control presenter.
 * @param {string} options.name The panel's element name on the presenter.
 * @param {ReturnType<typeof createAssistantPanelPlacement>} [options.placement]
 * @param {string} [options.handle] The selector of the panel's drag handle.
 */
export function bindAssistantPanelLayout({ ui, name, placement, handle }) {
  let cancelled = false;
  let teardown = () => {};
  void nextTick(() => {
    if (!cancelled) teardown = layOut({ ui, name, placement, handle });
  });
  return () => {
    cancelled = true;
    teardown();
  };
}

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

function layOut({ ui, name, placement = null, handle = null }) {
  const panel = ui.element(name);
  const root = ui.element('root');
  if (!panel || !root?.getBoundingClientRect) return () => {};
  const lifetime = new AbortController();
  const doc = panel.ownerDocument;
  const view = doc.defaultView || window;
  const listen = (target, event, handler, options = {}) =>
    target?.addEventListener(event, handler, {
      ...options,
      signal: lifetime.signal,
    });
  const isMobile = () => view.matchMedia?.(ASSISTANT_SHEET_MEDIA_QUERY).matches;
  const shown = (element) =>
    !element.hidden && element.checkVisibility?.() !== false;
  // Shown on the page, as an obstacle a docked panel keeps clear of.
  const onScreen = (element) => {
    if (element === panel || element.contains?.(panel)) return null;
    if (
      element.hidden ||
      element.checkVisibility?.({
        opacityProperty: true,
        visibilityProperty: true,
      }) === false
    )
      return null;
    const rect = element.getBoundingClientRect?.();
    return rect?.width > 0 && rect?.height > 0 ? rect : null;
  };
  const isRtl = () => view.getComputedStyle?.(root)?.direction === 'rtl';
  const floatingReply = panel.querySelector('#gev-chat-mini-reply');
  let frame = 0;
  let wasShown = false;
  let lastHeight = 0;
  let animateNext = false;
  let snapNext = false;
  let heightAnimation = null;
  let snapAnimation = null;
  let drag = null;
  // What the last placement depended on, short of measuring.
  let placedInputs = '';
  const animateHeight = (from, to) => {
    if (prefersReducedMotion(view)) return;
    heightAnimation?.cancel();
    heightAnimation = panel.animate?.(
      [
        { height: `${from}px`, overflow: 'hidden' },
        { height: `${to}px`, overflow: 'hidden' },
      ],
      { duration: 240, easing: EASING },
    );
    // Frames skipped while it runs are placed once it ends.
    if (heightAnimation) heightAnimation.onfinish = schedule;
  };
  // Ease from where the panel was to where it is now placed.
  const snapFrom = (before) => {
    const after = panel.getBoundingClientRect();
    const dx = before.left - after.left;
    const dy = before.bottom - after.bottom;
    if (prefersReducedMotion(view) || (!dx && !dy)) return;
    snapAnimation?.cancel();
    snapAnimation = panel.animate?.(
      [
        { transform: `translate(${dx}px, ${dy}px)` },
        { transform: 'translate(0, 0)' },
      ],
      { duration: SNAP_MS, easing: EASING },
    );
  };
  // The start-side inset the dock lines up with: where the left panel stack
  // opens its drawers, just clear of its rail.
  const dockStart = (rtl, w) => {
    const stack = doc.getElementById?.('left-panel-stack');
    const rect = stack ? onScreen(stack) : null;
    if (!rect) return GAP;
    return Math.max(EDGE, rtl ? w - rect.right : rect.left);
  };
  // The start-side panels a docked panel spanning top..bottom must clear:
  // the furthest of their end edges from the start, or 0.
  const startSideEnd = (rtl, w, top, bottom) => {
    let end = 0;
    for (const element of doc.querySelectorAll?.(START_SIDE) ?? []) {
      const rect = onScreen(element);
      if (!rect || !overlaps(top, bottom, rect.top, rect.bottom)) continue;
      // Only what starts on the start half of the screen.
      if (rtl ? rect.right < w / 2 : rect.left > w / 2) continue;
      end = Math.max(end, rtl ? w - rect.left : rect.right);
    }
    return end;
  };
  // The top of the HUD readouts under the span left..right, or Infinity.
  const readoutsTop = (left, right) => {
    let top = Infinity;
    for (const element of doc.querySelectorAll?.(HUD_READOUTS) ?? []) {
      const rect = onScreen(element);
      if (rect && overlaps(left, right, rect.left, rect.right))
        top = Math.min(top, rect.top);
    }
    return top;
  };
  const place = () => {
    const minimized = Boolean(panel.dataset.minimized);
    const mobile = isMobile();
    const floating = !mobile && Boolean(placement?.offset);
    // The height animation resizes the panel every frame. While it runs and
    // nothing it was placed for has changed, leave the placement as it is;
    // it is placed again when the animation finishes.
    const inputs = [
      minimized,
      mobile,
      panel.hidden,
      root.dataset?.chatOpen,
      root.dataset?.assistantMode,
      view.innerWidth,
      view.innerHeight,
      placement?.offset?.x,
      placement?.offset?.y,
    ].join('|');
    if (
      heightAnimation?.playState === 'running' &&
      !animateNext &&
      !snapNext &&
      inputs === placedInputs
    )
      return;
    placedInputs = inputs;
    if (lifetime.signal.aborted) return;
    if (panel.hidden || !shown(panel)) {
      wasShown = false;
      snapNext = false;
      return;
    }
    // Offsets are from the root's padding box, inside its border.
    const box = root.getBoundingClientRect();
    const anchor = {
      left: box.left + (root.clientLeft || 0),
      top: box.top + (root.clientTop || 0),
    };
    const anchorBottom = anchor.top + (root.clientHeight || box.height);
    const w = view.innerWidth;
    const h = view.innerHeight;
    const dockRect = doc
      .getElementById?.('command-dock')
      ?.getBoundingClientRect();
    const phoneStyle = mobile ? view.getComputedStyle?.(doc.body) : null;
    const leftInset =
      parseFloat(phoneStyle?.getPropertyValue('--mobile-left-inset')) || 0;
    const rightInset =
      parseFloat(phoneStyle?.getPropertyValue('--mobile-right-inset')) || 0;
    const sheetWidth = w - leftInset - rightInset - 16;
    const landscape = mobile && w > h && h <= 520 && dockRect?.width > 0;
    if (mobile && !minimized)
      panel.style.width = `${landscape ? Math.min(sheetWidth, dockRect.width) : sheetWidth}px`;
    else panel.style.removeProperty('width');
    // The CSS cap assumes the dock near the bottom; on a phone held sideways
    // the timeline lifts it, so the panel fits the room left and scrolls.
    const room = Math.min(dockRect?.top ?? Infinity, box.top) - 24;
    if (mobile && !minimized && Number.isFinite(room))
      panel.style.maxHeight = `${Math.max(120, room)}px`;
    else panel.style.removeProperty('max-height');
    const before = snapNext ? panel.getBoundingClientRect() : null;
    const rect = panel.getBoundingClientRect();
    const base = Math.min(dockRect?.top ?? Infinity, box.top);
    // The minimized chat's latest reply floats above its bar; keep it on
    // screen too.
    const replyRect = floatingReply?.getBoundingClientRect();
    const above = replyRect?.height ? Math.max(0, rect.top - replyRect.top) : 0;
    let x;
    let y;
    if (mobile) {
      // Phones: a sheet above the dock, on its centre line: full width in
      // portrait and the dock's width on a phone held sideways, clear of the
      // notch on either side. The bottom edge is the anchor, so height
      // changes grow upward.
      const centre = dockRect?.width
        ? dockRect.left + dockRect.width / 2
        : w / 2;
      x = clamp(
        centre - rect.width / 2,
        EDGE + leftInset,
        w - rect.width - EDGE - rightInset,
      );
      const ceiling = base - rect.height - GAP;
      y = Math.max(EDGE + above, Math.min(ceiling, h - rect.height - EDGE));
      panel.style.removeProperty('--gev-assistant-room');
    } else {
      const rtl = isRtl();
      const toX = (start) => (rtl ? w - start - rect.width : start);
      if (floating) {
        // Where it was dragged, kept inside the viewport as it resizes.
        const { offset } = placement;
        x = clamp(toX(offset.x), EDGE, w - rect.width - EDGE);
        y = clamp(
          h - offset.y - rect.height,
          EDGE + above,
          h - rect.height - EDGE,
        );
        panel.style.setProperty('--gev-assistant-room', `${h - 2 * EDGE}px`);
      } else {
        // Docked: the bottom-start corner, above the dock's top edge and
        // the HUD readouts under it, beside any drawer open on that side.
        let start = dockStart(rtl, w);
        let floor = Math.min(
          base,
          readoutsTop(toX(start), toX(start) + rect.width),
        );
        let top = floor - rect.height - GAP;
        // A minimized chat's reply floats above it, so it must clear the
        // drawers beside it too.
        const end = startSideEnd(rtl, w, top - above, floor);
        if (end + EDGE > start) {
          start = end + 12;
          floor = Math.min(
            base,
            readoutsTop(toX(start), toX(start) + rect.width),
          );
          top = floor - rect.height - GAP;
        }
        x = clamp(toX(start), EDGE, w - rect.width - EDGE);
        y = Math.max(EDGE + above, Math.min(top, h - rect.height - EDGE));
        // The height it may take without covering what it sits above.
        panel.style.setProperty(
          '--gev-assistant-room',
          `${Math.max(120, Math.round(floor - GAP - EDGE))}px`,
        );
      }
    }
    panel.style.left = `${x - anchor.left}px`;
    panel.style.top = 'auto';
    panel.style.bottom = `${anchorBottom - (y + rect.height)}px`;
    panel.style.transform = 'none';
    if (before) {
      snapNext = false;
      snapFrom(before);
    }
    // Grow from the panel shown before (chat and voice swap), or from this
    // panel's last height when its view changes. A running animation is
    // mid-flight, so its frames are not recorded as the panel's height.
    if (heightAnimation?.playState === 'running' && !animateNext) return;
    const height = rect.height;
    const previous = handoffs.get(root);
    const from = minimized
      ? 0
      : !wasShown
        ? previous?.panel !== panel && !shown(previous?.panel ?? panel)
          ? previous?.height
          : 0
        : animateNext
          ? lastHeight
          : 0;
    animateNext = false;
    wasShown = true;
    if (from && Math.abs(from - height) > 8) animateHeight(from, height);
    lastHeight = height;
    if (!minimized) handoffs.set(root, { panel, height });
  };
  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(place);
  };
  listen(view, 'resize', schedule);
  // The dock slides into place; observers report size changes, not moves.
  const commandDock = doc.getElementById?.('command-dock');
  listen(commandDock, 'transitionend', schedule);
  listen(commandDock, 'animationend', schedule);
  const resize = new ResizeObserver(schedule);
  resize.observe(panel);
  resize.observe(root);
  if (floatingReply) resize.observe(floatingReply);
  // Show, hide, minimize and view changes place at once; only resizes wait
  // for a frame. A view change animates from the old height.
  const changes = new MutationObserver((records) => {
    if (records.some((record) => record.attributeName === 'data-view'))
      animateNext = true;
    place();
  });
  changes.observe(panel, {
    attributes: true,
    attributeFilter: ['hidden', 'data-minimized', 'data-view'],
  });
  // Chat and voice hide each other through root state, not their own hidden.
  changes.observe(root, {
    attributes: true,
    attributeFilter: ['data-chat-open', 'data-assistant-mode'],
  });
  // A drawer opening on the start side, or the HUD turning on, moves the
  // docked panel beside or above it.
  const surroundings = new MutationObserver(schedule);
  const stack = doc.getElementById?.('left-panel-stack');
  if (stack) {
    surroundings.observe(stack, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'hidden'],
    });
    listen(stack, 'transitionend', schedule);
  }
  const hud = doc.getElementById?.('intel-hud');
  if (hud)
    surroundings.observe(hud, {
      attributes: true,
      attributeFilter: ['class', 'data-variant'],
    });
  const offPlacement = placement?.subscribe(({ snap }) => {
    if (snap) snapNext = true;
    place();
  });

  // A panel's floating offset from its viewport rectangle.
  const offsetOf = (left, top, rect) => ({
    x: isRtl() ? view.innerWidth - left - rect.width : left,
    y: view.innerHeight - top - rect.height,
  });

  // Undock and Dock: the shown panel tears off a little toward the middle,
  // or eases back to its corner.
  const offDock = placement
    ? ui.on('panel-dock', () => {
        if (panel.hidden || !shown(panel) || isMobile()) return;
        if (placement.floating) {
          placement.dock();
          return;
        }
        const rect = panel.getBoundingClientRect();
        const w = view.innerWidth;
        const h = view.innerHeight;
        const left = clamp(
          rect.left + (isRtl() ? -24 : 24),
          EDGE,
          w - rect.width - EDGE,
        );
        const top = clamp(rect.top - 24, EDGE, h - rect.height - EDGE);
        placement.set(offsetOf(left, top, rect), { snap: true });
      })
    : null;

  // Dragging by the header: past the threshold the panel floats with the
  // pointer, inside the viewport; Escape puts it back where it started.
  const endDrag = () => {
    if (!drag) return;
    const { pointerId, target, moved } = drag;
    drag = null;
    try {
      target.releasePointerCapture?.(pointerId);
    } catch {
      /* The capture may already be gone. */
    }
    if (moved) placement.setDragging(false);
  };
  if (placement && handle) {
    listen(panel, 'pointerdown', (event) => {
      if (drag || event.button !== 0 || event.isPrimary === false) return;
      if (isMobile()) return;
      const header = event.target?.closest?.(handle);
      if (!header || !panel.contains(header)) return;
      if (event.target.closest(NOT_A_HANDLE)) return;
      const panelRect = panel.getBoundingClientRect();
      const replyRect = floatingReply?.getBoundingClientRect();
      drag = {
        pointerId: event.pointerId,
        target: header,
        startX: event.clientX,
        startY: event.clientY,
        rect: panelRect,
        above: replyRect?.height
          ? Math.max(0, panelRect.top - replyRect.top)
          : 0,
        from: placement.offset,
        moved: false,
      };
    });
    listen(view, 'pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) <= DRAG_THRESHOLD_PX) return;
        drag.moved = true;
        snapAnimation?.cancel();
        try {
          drag.target.setPointerCapture?.(drag.pointerId);
        } catch {
          /* Capture is a nicety; window events still arrive. */
        }
        placement.setDragging(true);
      }
      event.preventDefault?.();
      const { rect, above } = drag;
      const left = clamp(
        rect.left + dx,
        EDGE,
        view.innerWidth - rect.width - EDGE,
      );
      const top = clamp(
        rect.top + dy,
        EDGE + above,
        view.innerHeight - rect.height - EDGE,
      );
      placement.set(offsetOf(left, top, rect), { persist: false });
    });
    listen(view, 'pointerup', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const moved = drag.moved;
      endDrag();
      if (moved) placement.set(placement.offset);
    });
    const cancel = () => {
      if (!drag) return;
      const { moved, from } = drag;
      endDrag();
      if (moved) placement.set(from, { snap: true });
    };
    listen(view, 'pointercancel', (event) => {
      if (drag && event.pointerId === drag.pointerId) cancel();
    });
    // Escape ends the drag only; the panel stays open.
    listen(
      view,
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !drag?.moved) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel();
      },
      { capture: true },
    );
  }
  place();
  return () => {
    endDrag();
    lifetime.abort();
    cancelAnimationFrame(frame);
    resize.disconnect();
    changes.disconnect();
    surroundings.disconnect();
    offPlacement?.();
    offDock?.();
    heightAnimation?.cancel();
    snapAnimation?.cancel();
  };
}
