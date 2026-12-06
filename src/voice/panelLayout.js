import { nextTick } from 'vue';
import { prefersReducedMotion } from '../reducedMotion.js';
import { coverStartPanels, startColumn } from '../ui/coveredStartPanels.js';
import { ASSISTANT_SHEET_MEDIA_QUERY } from '../ui/panelRailGeometry.js';

// The last height each dock root showed, so the next panel can grow from it.
const handoffs = new WeakMap();

/** Where a floating panel was left, kept in this browser. */
export const PANEL_OFFSET_KEY = 'gev.assistant.panelOffset';
/** Whether chat takes its whole column, kept in this browser. */
export const PANEL_EXPANDED_KEY = 'gev.assistant.panelExpanded';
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
// The globe actions, which a docked panel stays below while that leaves it
// MIN_ROOM: the chat's header, status and composer and a few lines between.
const TOP_ACTIONS = '#top-center-actions';
const RESET_ACTION = '#reset-globe-view';
const MIN_ROOM = 240;
const MIN_PANEL_HEIGHT = 120;
/** The least a panel above chat needs, with less room chat covers it: Data
    Layers' own controls take 195px of it while its search is open. */
const MIN_ABOVE = 260;
const MIN_WIDTH = 280;
/** The lane the side panels' icons take (--panel-rail-clearance). */
const RAIL_LANE = 48;
/** The gap between a panel and what it sits beside. */
const SIDE_GAP = 12;
// Where chat docks beside the command dock: under the title, from its logo.
const TITLE = '#title-bar';
const TITLE_LOGO = '#title-bar .title-logo';
const START_RAIL = '#left-panel-stack > .gev-panel-rail';
// How far the open panel reaches below the dock, so its composer's frame ends
// level with the dock's: the space ai-chat.css keeps under that frame. The
// credit line starts 10px below the dock.
const COMPOSER_INSET = 8;
// The docked bar's height, the dock's own (ai-chat.css).
const BAR_HEIGHT = 56;
const OPEN_SIDE_PANEL =
  ':scope > [data-panel-id]:not(.collapsed):not([hidden])';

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

function readExpanded(storage) {
  try {
    return storage?.getItem(PANEL_EXPANDED_KEY) === '1';
  } catch {
    return false;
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
  // Whether chat takes its whole column or leaves the panels room above it.
  let expanded = readExpanded(storage);
  let expandable = false;
  const listeners = new Set();
  const publish = (patch) => ui?.update?.('placement', patch);
  publish({ floating: Boolean(offset), dragging: false, expanded, expandable });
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
    /** Dock without easing, for a chat that is about to open. */
    reset() {
      expanded = readExpanded(storage);
      publish({ expanded });
      if (offset) placement.set(null);
    },
    get expanded() {
      return expanded;
    },
    /** `persist: false` leaves how chat opens next time as it was. */
    setExpanded(next, { persist = true } = {}) {
      expanded = Boolean(next);
      if (persist)
        try {
          storage?.setItem(PANEL_EXPANDED_KEY, expanded ? '1' : '0');
        } catch {
          /* Storage is optional. */
        }
      publish({ expanded });
      for (const listener of [...listeners]) listener({ snap: false });
    },
    /** Whether the column is tall enough for chat and a panel above it. */
    setExpandable(next) {
      if (expandable === next) return;
      expandable = next;
      publish({ expandable });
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
  // Chat, and Settings opened from it, dock on the search bar's line.
  const besideDock = () =>
    name === 'chatPanel' ||
    (name === 'voicePanel' && panel.dataset.context === 'chat');
  // Where the dock's row starts: its own edge, or that of a control an
  // application hangs off the search bar's start.
  const dockRowStart = (rtl, w, dockRect) => {
    const startOf = (rect) => (rtl ? w - rect.right : rect.left);
    let start = startOf(dockRect);
    for (const element of doc.getElementById?.('gev-omnibar')?.children ?? []) {
      const rect = onScreen(element);
      if (
        rect &&
        overlaps(rect.top, rect.bottom, dockRect.top, dockRect.bottom)
      )
        start = Math.min(start, startOf(rect));
    }
    return start;
  };
  // The space under the title and beside the dock, or null where chat does not
  // fit there. The bar ends at the dock's bottom edge, the open panel
  // COMPOSER_INSET below it.
  const spaceBesideDock = (rtl, w, dockRect, minimized) => {
    if (!dockRect?.height || doc.body.classList.contains('cockpit-mode'))
      return null;
    // Without the search bar the map's credits sit above the dock, where
    // chat would cover them.
    if (!doc.getElementById?.('gev-omnibar')) return null;
    const title = doc.querySelector?.(TITLE);
    const logo = doc.querySelector?.(TITLE_LOGO);
    const titleRect = title && onScreen(title);
    const logoRect = logo && onScreen(logo);
    if (!titleRect || !logoRect) return null;
    const edge = Math.max(EDGE, rtl ? w - logoRect.right : logoRect.left);
    // The open panel leaves the side panels' icons a lane under the logo.
    const rail = minimized ? null : doc.querySelector?.(START_RAIL);
    const lane =
      rail && onScreen(rail)
        ? parseFloat(
            view
              .getComputedStyle?.(rail)
              ?.getPropertyValue('--panel-rail-clearance'),
          ) || RAIL_LANE
        : 0;
    const start = edge + lane;
    const width = dockRowStart(rtl, w, dockRect) - SIDE_GAP - start;
    if (width < MIN_WIDTH) return null;
    const left = rtl ? w - start - width : start;
    const top =
      Math.max(
        titleRect.bottom,
        actionsBottom(doc.querySelector?.(TOP_ACTIONS), left, left + width),
      ) + GAP;
    const bottom = dockRect.bottom + (minimized ? 0 : COMPOSER_INSET);
    const room = Math.floor(bottom - top);
    if (room < MIN_ROOM) return null;
    // Half the column, where a panel fits in the rest.
    const half = Math.min(
      Math.floor((room - SIDE_GAP) / 2),
      room - SIDE_GAP - MIN_ABOVE,
    );
    const split = lane && half >= MIN_ROOM ? half : null;
    const column = lane && {
      top,
      bottom: split ? bottom - split - SIDE_GAP : bottom,
      start: edge,
    };
    return { start, width, room, bottom, split, column };
  };
  // Uncover the start-side panels: chat shrinks to leave them room, or steps
  // down to its bar where the column is too short for both.
  let canSplit = false;
  const stepAside = () => {
    if (!canSplit) return void ui.emit?.('chat-step-aside');
    animateNext = true;
    placement.setExpanded(false, { persist: false });
  };
  const shareColumn = (column) => {
    const was = startColumn.value;
    if (
      column && was
        ? Object.keys(column).some((key) => column[key] !== was[key])
        : column !== was
    )
      startColumn.value = column;
  };
  // What chat beside the dock lies over steps out of the way (ai-chat.css).
  // `split` shares the column with the start-side panels and hides only the
  // readouts, `panel` covers the panels too, and the minimized `bar` hides
  // only the bottom readout.
  let uncovered = null;
  const markBesideDock = (mode) => {
    if ((panel.dataset.besideDock ?? null) === mode) return;
    uncovered?.();
    uncovered = mode === 'panel' ? coverStartPanels(stepAside) : null;
    if (mode) panel.dataset.besideDock = mode;
    else delete panel.dataset.besideDock;
    const shownModes = [
      ...(root.querySelectorAll?.('[data-beside-dock]') ?? []),
    ].map((element) => element.dataset.besideDock);
    const current =
      ['panel', 'split'].find((shown) => shownModes.includes(shown)) ??
      shownModes[0];
    // The body's mark hides what chat covers (ai-chat.css); the root's is one
    // the callouts' host watches, so they move off chat (worldOverlay.js).
    for (const element of [doc.body, root]) {
      if (current) element.dataset.chatBesideDock = current;
      else delete element.dataset.chatBesideDock;
    }
    // Last: the panels are laid out at once, and hidden they measure empty.
    if (!current || current === 'bar') shareColumn(null);
  };
  const actionsBottom = (element, left, right) => {
    const rect = element ? onScreen(element) : null;
    return rect && overlaps(left, right, rect.left, rect.right)
      ? rect.bottom
      : 0;
  };
  const markDockOverlap = (overlapping) => {
    if (panel.hasAttribute('data-overlaps-dock') === overlapping) return;
    panel.toggleAttribute('data-overlaps-dock', overlapping);
    const dock = doc.getElementById?.('command-dock');
    const raised = !!dock?.querySelector('[data-overlaps-dock]:not([hidden])');
    dock?.toggleAttribute('data-assistant-overlaps-dock', raised);
    doc
      .getElementById?.('gev-omnibar')
      ?.toggleAttribute('data-assistant-overlaps-dock', raised);
  };
  const allowFloatingSize = () => {
    panel.style.removeProperty('max-width');
    panel.style.setProperty(
      '--gev-assistant-room',
      `${view.innerHeight - 2 * EDGE}px`,
    );
  };
  const place = () => {
    const minimized = Boolean(panel.dataset.minimized);
    const mobile = isMobile();
    const floating = !mobile && Boolean(placement?.offset);
    const expanded = doc.body.classList.contains('context-docked');
    const actionsEl = doc.querySelector?.(TOP_ACTIONS);
    const actionsShift =
      actionsEl?.style?.getPropertyValue('--top-actions-shift') ?? '';
    // The height animation resizes the panel every frame. While it runs and
    // nothing it was placed for has changed, leave the placement as it is;
    // it is placed again when the animation finishes.
    const inputs = [
      minimized,
      mobile,
      expanded,
      actionsShift,
      panel.hidden,
      root.dataset?.chatOpen,
      root.dataset?.assistantMode,
      view.innerWidth,
      view.innerHeight,
      placement?.offset?.x,
      placement?.offset?.y,
      placement?.expanded,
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
      markDockOverlap(false);
      markBesideDock(null);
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
    const base = Math.min(dockRect?.top ?? Infinity, box.top);
    const rtl = !mobile && isRtl();
    const docked = !mobile && !floating;
    // Stories and the clean view hide the page around chat. It keeps its
    // place and its cover meanwhile, so a panel asked for on the way back
    // still uncovers.
    const title = doc.querySelector?.(TITLE);
    if (
      docked &&
      panel.dataset.besideDock &&
      (panel.dataset.besideDock === 'bar') === minimized &&
      besideDock() &&
      title &&
      !onScreen(title) &&
      !doc.body.classList.contains('cockpit-mode')
    )
      return;
    let space =
      docked && besideDock()
        ? spaceBesideDock(rtl, w, dockRect, minimized)
        : null;
    // The bar is marked once it is known to fit, below: each write lays the
    // left rail out again.
    if (!(space && minimized && panel.dataset.besideDock === 'bar')) {
      canSplit = Boolean(space?.split && placement);
      const split = canSplit && !placement.expanded;
      if (split) space.room = space.split;
      markBesideDock(space && !minimized ? (split ? 'split' : 'panel') : null);
    }
    if (besideDock()) placement?.setExpandable(Boolean(space?.split));
    const dockOrigin = docked ? dockStart(rtl, w) : 0;
    // The open Context the panel stops short of: the whole column while it is
    // expanded, else its panel.
    const beside = expanded
      ? context
      : context?.querySelector?.(OPEN_SIDE_PANEL);
    const besideRect = docked && beside && onScreen(beside);
    // How far a panel starting at `start` can reach. The expanded Context
    // always stays clear; its panel only while MIN_WIDTH fits before it, so
    // a docked panel lies over that rather than over the start side.
    const reachFrom = (start) => {
      if (!besideRect) return w;
      const edge = rtl ? w - besideRect.right : besideRect.left;
      return expanded || edge - start - EDGE >= MIN_WIDTH ? edge : w;
    };
    const column = expanded && besideRect;
    const columnLimit = column ? (rtl ? w - column.right : column.left) : w;
    // When contextDockTop shifts the globe actions beside expanded Context in a
    // short window, keep Reset clear horizontally if the panel rises across it.
    const resetEl =
      column && actionsShift && onScreen(actionsEl)
        ? actionsEl.querySelector?.(RESET_ACTION)
        : null;
    const reset = resetEl ? onScreen(resetEl) : null;
    const reserveReset =
      Boolean(reset) &&
      Math.min(
        base,
        readoutsTop(
          rtl ? w - columnLimit : dockOrigin,
          rtl ? w - dockOrigin : columnLimit,
        ),
      ) -
        GAP -
        (reset.bottom + GAP) <
        MIN_ROOM;
    const limit = reserveReset
      ? Math.min(columnLimit, rtl ? w - reset.right : reset.left)
      : reachFrom(dockOrigin);
    const origin = column
      ? Math.min(dockOrigin, Math.max(EDGE, limit - EDGE - MIN_WIDTH))
      : dockOrigin;
    // Size before measuring: a narrower chat can wrap onto more lines.
    if (space) {
      panel.style.maxWidth = `${space.width}px`;
      panel.style.setProperty('--gev-assistant-room', `${space.room}px`);
    } else if (docked)
      panel.style.maxWidth = `${Math.max(0, limit - origin - EDGE)}px`;
    else if (floating) allowFloatingSize();
    else panel.style.removeProperty('max-width');
    let rect = panel.getBoundingClientRect();
    let height = rect.height;
    // The panels above chat are as wide as it is.
    if (space?.column) shareColumn({ ...space.column, width: rect.width });
    // The minimized chat's latest reply floats above its bar; keep it on
    // screen too.
    const replyRect = floatingReply?.getBoundingClientRect();
    const above = replyRect?.height ? Math.max(0, rect.top - replyRect.top) : 0;
    // The bar and the reply above it leave the start side in view, so they
    // move beside a drawer they would reach, as elsewhere. Measured at the
    // docked height, or the answer would change once the bar is marked.
    if (
      space &&
      minimized &&
      startSideEnd(
        rtl,
        w,
        space.bottom - Math.max(height, BAR_HEIGHT) - above,
        space.bottom,
      ) +
        EDGE >
        space.start
    ) {
      space = null;
      markBesideDock(null);
      panel.style.maxWidth = `${Math.max(0, limit - origin - EDGE)}px`;
      rect = panel.getBoundingClientRect();
      height = rect.height;
    } else if (space && minimized) {
      // Marked, the bar takes the search bar's height.
      markBesideDock('bar');
      rect = panel.getBoundingClientRect();
      height = rect.height;
    }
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
      const toX = (start) => (rtl ? w - start - rect.width : start);
      if (space) {
        // Chat beside the dock: level with the search bar, from under the
        // title's logo, clear of the dock's row.
        x = toX(space.start);
        if (!minimized) height = space.room;
        y = space.bottom - height;
      } else if (floating) {
        // Where it was dragged, kept inside the viewport as it resizes.
        const { offset } = placement;
        x = clamp(toX(offset.x), EDGE, w - rect.width - EDGE);
        let bottom = h - EDGE;
        // Put above the dock, it stays above: too tall, it shrinks to the
        // room there instead of reaching over the search bar.
        const overDock = (dockRect?.top ?? 0) - GAP;
        const room = overDock - EDGE - above;
        if (
          room >= MIN_PANEL_HEIGHT &&
          h - offset.y <= overDock + 1 &&
          overlaps(x, x + rect.width, dockRect.left, dockRect.right)
        ) {
          bottom = overDock;
          if (!minimized && rect.height > room) {
            panel.style.setProperty('--gev-assistant-room', `${room}px`);
            rect = panel.getBoundingClientRect();
            height = Math.min(rect.height, room);
          }
        }
        y = clamp(h - offset.y - height, EDGE + above, bottom - height);
      } else {
        // Docked: the bottom-start corner, above the dock's top edge and
        // the HUD readouts under it, beside any drawer open on that side.
        let start = origin;
        let floor = Math.min(
          base,
          readoutsTop(toX(start), toX(start) + rect.width),
        );
        let top = floor - rect.height - GAP;
        // A minimized chat's reply floats above it, so it must clear the
        // drawers beside it too.
        const end = startSideEnd(rtl, w, top - above, floor);
        if (end + EDGE > start) {
          start = end + SIDE_GAP;
          // Narrow beside the drawer when MIN_WIDTH fits; overlap it only if not.
          const stop = expanded ? limit : reachFrom(start);
          const roomBesideDrawer = stop - start - EDGE;
          if (roomBesideDrawer >= MIN_WIDTH && rect.width > roomBesideDrawer) {
            panel.style.maxWidth = `${roomBesideDrawer}px`;
            rect = panel.getBoundingClientRect();
            height = rect.height;
          }
          // The expanded Context stays clear when both cannot fit.
          start = Math.min(start, stop - rect.width - EDGE);
          floor = Math.min(
            base,
            readoutsTop(toX(start), toX(start) + rect.width),
          );
          top = floor - rect.height - GAP;
        }
        x = clamp(toX(start), EDGE, w - rect.width - EDGE);
        // Below the globe actions where they lie over it, else the edge;
        // in a window too low for both, it rises over them to the edge.
        const actions = actionsBottom(actionsEl, x, x + rect.width);
        const roomBelowActions = floor - GAP - (actions + GAP);
        // The standalone host card does not use the panel's height cap.
        const ceiling =
          actions &&
          roomBelowActions >= MIN_ROOM &&
          (name !== 'card' || height <= roomBelowActions)
            ? actions + GAP
            : EDGE;
        // Keep a usable panel even when it must overlap the dock.
        const room = Math.max(
          MIN_PANEL_HEIGHT,
          Math.floor(floor - GAP - ceiling),
        );
        panel.style.setProperty('--gev-assistant-room', `${room}px`);
        // Assistant panels capped by --gev-assistant-room may still measure at the previous height.
        if (!minimized && name !== 'card') height = Math.min(height, room);
        y = Math.max(ceiling + above, Math.min(top, h - height - EDGE));
      }
    }
    const omnibar = docked && doc.getElementById?.('gev-omnibar');
    const search = omnibar && onScreen(omnibar);
    markDockOverlap(
      Boolean(
        search &&
        overlaps(x, x + rect.width, search.left, search.right) &&
        overlaps(y, y + height, search.top, search.bottom),
      ),
    );
    panel.style.left = `${x - anchor.left}px`;
    panel.style.top = 'auto';
    panel.style.bottom = `${anchorBottom - (y + height)}px`;
    panel.style.transform = 'none';
    if (before) {
      snapNext = false;
      snapFrom(before);
    }
    // Grow from the panel shown before (chat and voice swap), or from this
    // panel's last height when its view changes. A running animation is
    // mid-flight, so its frames are not recorded as the panel's height.
    if (heightAnimation?.playState === 'running' && !animateNext) return;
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
  // Chat beside the dock starts under the title, which can grow a line.
  const title = doc.querySelector?.(TITLE);
  if (title) resize.observe(title);
  // A control hung off the search bar's start narrows chat beside it, also
  // when it only shows, hides or changes width.
  const search = doc.getElementById?.('gev-omnibar');
  const observeSearchRow = () => {
    for (const element of search.children) resize.observe(element);
  };
  const searchRow = new MutationObserver((records) => {
    for (const { removedNodes } of records)
      for (const node of removedNodes)
        if (node.nodeType === 1) resize.unobserve(node);
    observeSearchRow();
    schedule();
  });
  if (search) {
    observeSearchRow();
    searchRow.observe(search, { childList: true });
  }
  const context = doc.getElementById?.('right-context-rail');
  if (context) resize.observe(context);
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
    attributeFilter: ['hidden', 'data-minimized', 'data-view', 'data-context'],
  });
  // Chat and voice hide each other through root state, not their own hidden.
  changes.observe(root, {
    attributes: true,
    attributeFilter: ['data-chat-open', 'data-assistant-mode'],
  });
  // A drawer opening on the start side, or the HUD turning on, moves the
  // docked panel beside or above it. The rail's own classes, which it can
  // write every frame, move nothing here.
  const surroundings = new MutationObserver((records) => {
    if (!records.every(({ target }) => target.closest?.('.gev-panel-rail')))
      schedule();
  });
  surroundings.observe(doc.body, {
    attributes: true,
    attributeFilter: ['class'],
  });
  // The timeline class and --credit-line-height move the dock without
  // resizing it or its voice control.
  surroundings.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style', 'dir'],
  });
  const stack = doc.getElementById?.('left-panel-stack');
  if (stack) {
    surroundings.observe(stack, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'hidden'],
    });
    listen(stack, 'transitionend', schedule);
    // A drawer gets its height from the stack's own layout, after it opens.
    for (const drawer of stack.querySelectorAll?.(':scope > [data-panel-id]') ??
      [])
      resize.observe(drawer);
  }
  const dataPanel = doc.getElementById?.('data-panel');
  if (dataPanel)
    surroundings.observe(dataPanel, {
      attributes: true,
      attributeFilter: ['class', 'hidden'],
    });
  const hud = doc.getElementById?.('intel-hud');
  if (hud)
    surroundings.observe(hud, {
      attributes: true,
      attributeFilter: ['class', 'data-variant'],
    });
  const topActions = doc.querySelector?.(TOP_ACTIONS);
  if (topActions)
    surroundings.observe(topActions, {
      attributes: true,
      attributeFilter: ['style', 'hidden'],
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

  // Expand and Shrink: chat takes its whole column, or leaves the top half to
  // the panels.
  const offExpand = placement
    ? ui.on('panel-expand', () => {
        if (panel.hidden || !shown(panel) || !panel.dataset.besideDock) return;
        animateNext = true;
        placement.setExpanded(!placement.expanded);
      })
    : null;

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
        if (panel.dataset.besideDock) {
          // From the dock's own line it lifts clear of the dock: floating, it
          // is wider and would reach over it.
          const dockTop = doc
            .getElementById?.('command-dock')
            ?.getBoundingClientRect().top;
          const rtl = isRtl();
          const bottom = dockTop - GAP;
          const from = (rtl ? w - rect.right : rect.left) + 24;
          // The drawers it covered show again: beside them if it fits there,
          // at its floating size, and never under expanded Context.
          markBesideDock(null);
          allowFloatingSize();
          const { width, height } = panel.getBoundingClientRect();
          const contextRect = doc.body.classList.contains('context-docked')
            ? onScreen(doc.getElementById('right-context-rail') ?? panel)
            : null;
          const limit = contextRect
            ? rtl
              ? w - contextRect.right
              : contextRect.left
            : w;
          const beside =
            startSideEnd(rtl, w, bottom - height, bottom) + SIDE_GAP;
          const last = limit - width - EDGE;
          const start =
            beside > SIDE_GAP && beside <= last
              ? beside
              : Math.max(EDGE, Math.min(from, last));
          placement.set({ x: start, y: h - bottom }, { snap: true });
          return;
        }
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
        // A docked panel can grow when it tears away. Use its floating size
        // for the bottom offset while keeping the grab point on its header.
        markBesideDock(null);
        allowFloatingSize();
        drag.floatingRect = panel.getBoundingClientRect();
      }
      event.preventDefault?.();
      const { rect: origin, floatingRect: rect, above } = drag;
      const left = clamp(
        origin.left + dx,
        EDGE,
        view.innerWidth - rect.width - EDGE,
      );
      const top = clamp(
        origin.top + dy,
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
    markDockOverlap(false);
    markBesideDock(null);
    searchRow.disconnect();
    lifetime.abort();
    cancelAnimationFrame(frame);
    resize.disconnect();
    changes.disconnect();
    surroundings.disconnect();
    offPlacement?.();
    offDock?.();
    offExpand?.();
    heightAnimation?.cancel();
    snapAnimation?.cancel();
  };
}
