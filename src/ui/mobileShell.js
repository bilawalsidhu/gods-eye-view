/**
 * Phone shell for narrow viewports (≤720px). The globe stays full screen and a
 * bottom tab bar opens one sheet at a time; each sheet shows existing panels,
 * which stay where they are in the rails while CSS presents them
 * (styles/mobile-shell.css). The command dock is the desktop one, above the
 * tab bar; while a keyboard is on screen the shell reports the height it
 * covers (--mobile-keyboard-inset), so the dock rises above it. Desktop never
 * sees the class or the sheet state.
 *
 * Sheets borrow panels: the panels a sheet expands are put back exactly as
 * they were when the sheets close, and nothing a sheet does is persisted or
 * treated as the user's own panel choice.
 *
 * Adapted from the phone tab-shell proposed in public PR #203 by blearymoth.
 */

import { EXCLUSIVE_SURFACE_CLASSES } from '../exclusiveSurfaces.js';
import { msg } from '../i18n/index.js';
import {
  prefersCollapsed as prefersStateCollapsed,
  readPanelState,
} from './rail/panelState.js';

import {
  MOBILE_SHELL_CLASS,
  MOBILE_SHEET_ATTR,
  MOBILE_SHEET_PANELS,
} from './mobileSheets.js';
import { flushPanelContent } from './rail/panelContent.js';

export {
  MOBILE_SHELL_CLASS,
  MOBILE_SHEET_ATTR,
  MOBILE_SHEET_PANELS,
  sheetForPanelId,
} from './mobileSheets.js';

export const MOBILE_SHELL_MEDIA_QUERY = '(max-width: 720px)';
/** On the page root while a phone keyboard covers part of the screen. */
const KEYBOARD_OPEN_CLASS = 'mobile-keyboard-open';
/**
 * With it, while the keyboard has shrunk the window itself (an app's WebView)
 * rather than only the visual viewport: the tab bar would sit on the keyboard.
 */
const KEYBOARD_RESIZED_CLASS = 'mobile-keyboard-resized';
/** A window this much shorter than its tallest at the same width has a keyboard. */
const KEYBOARD_MIN_SHRINK = 150;
/**
 * Layout-pixel reduction of the visual viewport (after undoing pinch zoom)
 * that counts as a keyboard or iOS accessory bar, avoiding zoom rounding and
 * small browser chrome changes.
 */
const KEYBOARD_MIN_VISUAL_COVER = 40;
export const MOBILE_TABS = Object.freeze([
  Object.freeze({ sheet: 'layers', label: msg('Layers'), icon: 'layers' }),
  // Cameras and street-level photos have no tab of their own: their cards
  // open in Context, and their filters are on their Data Layers rows.
  Object.freeze({ sheet: 'context', label: msg('Context'), icon: 'radar' }),
  Object.freeze({ sheet: 'more', label: msg('More'), icon: 'more_horiz' }),
]);

/**
 * Surfaces that own the screen close the open sheet and keep sheets closed.
 * Scene playback is the exception: its STOP control lives in the Scenes panel
 * (Layers sheet), and a phone has no Escape key to stop it otherwise.
 */
const SHEET_BLOCKING_CLASSES = Object.freeze(
  EXCLUSIVE_SURFACE_CLASSES.filter((name) => name !== 'scene-playback-mode'),
);

/** Every panel any sheet borrows. */
const BORROWED_PANELS = Object.freeze([
  ...new Set(Object.values(MOBILE_SHEET_PANELS).flat()),
]);

const BORROW_OPTIONS = Object.freeze({ persist: false, syncShare: false });

/**
 * The sheet after a tab press: the same tab closes its sheet, another opens.
 * @param {string|null} current
 * @param {string|null} pressed
 * @returns {string|null}
 */
export function nextSheet(current, pressed) {
  if (!pressed || !Object.hasOwn(MOBILE_SHEET_PANELS, pressed)) return null;
  return current === pressed ? null : pressed;
}

function sheetBlocked(body) {
  return SHEET_BLOCKING_CLASSES.some((name) => body.classList.contains(name));
}

function currentSheetOf(body) {
  const value = body.getAttribute(MOBILE_SHEET_ATTR);
  return value && Object.hasOwn(MOBILE_SHEET_PANELS, value) ? value : null;
}

/**
 * Wires the phone shell: the media gate, tab bar, backdrop, Escape, focus,
 * and closing for full-screen modes. The shell publishes its tabs, whether it
 * is on and which sheet is open; Core's dock renders the tab bar and the
 * backdrop at the end of the page from its first publish until it is
 * destroyed, and the shell takes their clicks from the document.
 * @param {object} input
 * @param {(panelId: string, collapsed: boolean, options?: object) => void} input.setPanelCollapsed
 * @param {Document} [input.documentRef]
 * @param {(query: string) => MediaQueryList} [input.matchMedia]
 * @param {typeof MutationObserver} [input.MutationObserverImpl]
 * @param {typeof ResizeObserver} [input.ResizeObserverImpl]
 * @param {(panel: Element) => object} [input.readPanel] A panel's state as its
 *   owner presented it; its classes by default.
 * @param {(callback: () => void) => number} [input.requestFrame]
 * @param {() => void} [input.onSheetsClosed] Runs after the last sheet closes
 *   and its panels are put back (e.g. to refresh the share link).
 * @param {(view: ?{enabled: boolean, sheet: string|null, tabs: typeof MOBILE_TABS}) => void} [input.publish]
 *   Receives the tab bar: whether the shell is on, the open sheet and the
 *   tabs; null once the shell is destroyed.
 * @param {(callback: () => void) => void} [input.afterPublish] Runs a callback
 *   once the sheet and tab bar have rendered, before choosing a focus target.
 * @param {(share: number) => void} [input.onSheetCover] Hears how much of the
 *   window's height the open sheet covers, 0 to 1, whenever that or the sheet
 *   changes; 0 with none open.
 * @param {VisualViewport} [input.visualViewport] What the page shows of the
 *   layout viewport; the part a keyboard covers is the rest.
 * @param {Window} [input.windowRef] The window whose size a keyboard may
 *   shrink.
 * @param {() => boolean} [input.canStepBack] Whether the Context sheet's card
 *   has a card to step back to.
 * @param {() => void} [input.stepBack] Steps back to it (a rightward swipe
 *   across the Context sheet, the phone's back gesture).
 * @returns {{ destroy: () => void, setSheet: (sheet: string|null) => void, getSheet: () => string|null, sharedCollapsed: (panelId: string) => boolean|undefined }}
 */
export function initMobileShell({
  setPanelCollapsed,
  readPanel = readPanelState,
  documentRef = globalThis.document,
  matchMedia = globalThis.matchMedia?.bind(globalThis),
  MutationObserverImpl = globalThis.MutationObserver,
  ResizeObserverImpl = globalThis.ResizeObserver,
  requestFrame = globalThis.requestAnimationFrame?.bind(globalThis),
  onSheetsClosed = () => {},
  onSheetCover = () => {},
  publish = () => {},
  afterPublish = (callback) => callback(),
  visualViewport = globalThis.visualViewport,
  windowRef = globalThis,
  canStepBack = () => false,
  stepBack = () => {},
} = {}) {
  const body = documentRef.body;
  const viewport = documentRef.querySelector('meta[name="viewport"]');
  const viewportContent = viewport?.getAttribute('content') ?? null;
  const removers = [];
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    removers.push(() => target.removeEventListener(type, handler, options));
  };
  const element = (id) => documentRef.getElementById(id);
  const isRtl = () => documentRef.documentElement?.dir === 'rtl';
  const rails = ['left-panel-stack', 'right-context-rail']
    .map(element)
    .filter(Boolean);
  const viewSwitcher = element('view-switcher');
  const shown = (node) =>
    node && globalThis.getComputedStyle?.(node).display !== 'none';

  /**
   * Panel states from before the first sheet opened (`before`) and right after
   * the open sheet was set up (`applied`); null when closed.
   */
  let borrowed = null;
  let returnFocus = null;
  // Opening a sheet or destroying the shell cancels a pending focus return.
  let focusReturns = 0;
  let swipe = null;
  const written = new Map();

  const writeVar = (name, value) => {
    if (written.get(name) === value) return;
    written.set(name, value);
    body.style.setProperty(name, value);
  };

  let coveredBy = null;
  let coveredShare = 0;
  const reportCover = (share) => {
    // Another sheet as tall may cover another share of the map.
    const sheet = share > 0 ? currentSheetOf(body) : null;
    if (share === coveredShare && sheet === coveredBy) return;
    coveredShare = share;
    coveredBy = sheet;
    onSheetCover(share);
  };

  // The required map attribution sits above everything the sheet covers.
  const measureSheet = () => {
    if (!body.classList.contains(MOBILE_SHELL_CLASS)) return;
    // Buttons can appear later or wrap after a locale/font change. Reuse the
    // shell observer so navigation clears the actual switcher, not a guess.
    writeVar(
      '--mobile-view-switcher-height',
      `${Math.ceil(shown(viewSwitcher) ? viewSwitcher.getBoundingClientRect().height : 0)}px`,
    );
    const height = Math.max(
      0,
      ...rails.map((rail) =>
        shown(rail) ? rail.getBoundingClientRect().height : 0,
      ),
    );
    writeVar('--mobile-sheet-height', `${Math.round(height)}px`);
    const viewportHeight = globalThis.innerHeight || 0;
    const cover = Math.max(
      0,
      ...rails
        .filter(shown)
        .map((node) => viewportHeight - node.getBoundingClientRect().top),
    );
    writeVar('--mobile-sheet-cover', `${Math.round(cover)}px`);
    reportCover(viewportHeight > 0 ? Math.min(1, cover / viewportHeight) : 0);
  };

  // A phone keyboard covers the bottom of the layout viewport, where the dock
  // is. Pinch zoom also shrinks the visual viewport, even with a field focused.
  const editing = () =>
    documentRef.activeElement?.matches?.(
      'input, textarea, [contenteditable]:not([contenteditable="false"])',
    ) ?? false;
  // An app's WebView shrinks the window itself for the keyboard, so the visual
  // viewport leaves nothing out: there, a window well short of the tallest
  // seen at its width is the keyboard's doing. A new width (a rotation) starts
  // the tallest afresh.
  let tallest = { width: NaN, height: 0 };
  const windowShrunk = () => {
    const width = windowRef.innerWidth || 0;
    const height = windowRef.innerHeight || 0;
    if (width !== tallest.width) tallest = { width, height };
    else tallest.height = Math.max(tallest.height, height);
    return tallest.height - height > KEYBOARD_MIN_SHRINK;
  };
  const measureKeyboard = () => {
    if (!body.classList.contains(MOBILE_SHELL_CLASS)) return;
    const resized = windowShrunk() && editing();
    // Undo pinch zoom only to detect a keyboard. Position the dock at the
    // actual visual bottom in layout pixels, including any pan.
    const height = windowRef.innerHeight || 0;
    const scale = visualViewport?.scale ?? 1;
    const covered =
      visualViewport &&
      editing() &&
      height - visualViewport.height * scale >
        Math.max(KEYBOARD_MIN_VISUAL_COVER, scale * 4)
        ? height - visualViewport.height - visualViewport.offsetTop
        : 0;
    const inset = Math.max(0, Math.round(covered));
    writeVar('--mobile-keyboard-inset', `${inset}px`);
    // With a keyboard up the dock and its results take the screen above it;
    // the top corner buttons step aside, and the tab bar too when it would sit
    // on the keyboard (mobile-shell.css).
    if (inset > 0 || resized) body.classList.add(KEYBOARD_OPEN_CLASS);
    else body.classList.remove(KEYBOARD_OPEN_CLASS);
    if (resized) body.classList.add(KEYBOARD_RESIZED_CLASS);
    else body.classList.remove(KEYBOARD_RESIZED_CLASS);
  };
  const clearKeyboard = () => {
    written.delete('--mobile-keyboard-inset');
    body.style.removeProperty('--mobile-keyboard-inset');
    body.classList.remove(KEYBOARD_OPEN_CLASS, KEYBOARD_RESIZED_CLASS);
  };
  if (visualViewport) {
    listen(visualViewport, 'resize', measureKeyboard);
    listen(visualViewport, 'scroll', measureKeyboard);
  }
  if (typeof windowRef.addEventListener === 'function') {
    listen(windowRef, 'resize', measureKeyboard);
    // The sheet can keep its height while the window's changes.
    listen(windowRef, 'resize', measureSheet);
  }
  listen(documentRef, 'focusin', measureKeyboard);
  listen(documentRef, 'focusout', () => requestFrame?.(measureKeyboard));

  const resize =
    typeof ResizeObserverImpl === 'function'
      ? new ResizeObserverImpl(measureSheet)
      : null;
  removers.push(() => resize?.disconnect());

  const isCollapsed = (panelId) => {
    const panel = element(panelId);
    return panel ? readPanel(panel).collapsed : true;
  };
  // The user's preference, as share links record it.
  const prefersCollapsed = (panelId) => {
    const panel = element(panelId);
    return panel ? prefersStateCollapsed(readPanel(panel)) : true;
  };

  const panelStates = () =>
    new Map(
      BORROWED_PANELS.map((panelId) => [panelId, prefersCollapsed(panelId)]),
    );

  // Undo only what opening the sheet did (including side effects, such as dock
  // trays closing each other). A panel the user changed since stays as they
  // left it, and becomes the state later sheets put back.
  const restoreBorrowed = () => {
    if (!borrowed) return;
    for (const [panelId, before] of borrowed.before) {
      const now = prefersCollapsed(panelId);
      if (now !== borrowed.applied.get(panelId))
        borrowed.before.set(panelId, now);
      else if (now !== before)
        setPanelCollapsed(panelId, before, BORROW_OPTIONS);
    }
  };

  const publishChrome = () =>
    publish({
      enabled: body.classList.contains(MOBILE_SHELL_CLASS),
      sheet: currentSheetOf(body),
      tabs: MOBILE_TABS,
    });

  const present = (sheet) => {
    if (sheet) body.setAttribute(MOBILE_SHEET_ATTR, sheet);
    else body.removeAttribute(MOBILE_SHEET_ATTR);
    publishChrome();
    measureSheet();
  };

  /**
   * Repaint what every panel in the sheet's rail owes. The sheet shows more
   * than the panels it expands (Tools under Layers), and repainting a
   * panel it hides costs one paint of owed content.
   */
  const revealSheetContent = (sheet) => {
    const rail = element(MOBILE_SHEET_PANELS[sheet][0])?.parentElement;
    for (const panel of rail?.children ?? []) flushPanelContent(panel);
  };

  /** The first visible control of the sheet's first panel, for focus on open. */
  const sheetFocusTarget = (sheet) => {
    const panel = element(MOBILE_SHEET_PANELS[sheet][0]);
    const controls =
      panel?.querySelectorAll?.(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? [];
    // Sheets hide some panel chrome (tray toggles, pins) that stays in the
    // DOM, and a panel's own collapse control is a poor first stop.
    return (
      [...controls].find(
        (control) =>
          control.getClientRects().length > 0 &&
          !control.matches?.('.panel-collapse-btn'),
      ) ?? null
    );
  };

  // A press is down or its click has yet to come, and a sheet opened meanwhile.
  let pressing = false;
  let openedByPress = false;

  const setSheet = (requested) => {
    swipe = null;
    if (!body.classList.contains(MOBILE_SHELL_CLASS)) return;
    const sheet = sheetBlocked(body) ? null : requested;
    const previous = currentSheetOf(body);
    if (previous === sheet) return;
    if (sheet && pressing) openedByPress = true;
    if (!previous) {
      focusReturns += 1;
      borrowed = { before: panelStates(), applied: panelStates() };
      returnFocus = documentRef.activeElement ?? null;
    } else {
      restoreBorrowed();
    }
    // A sheet shows panels of its rail that may already be expanded, so
    // nothing presents them open: repaint what they owe before the sheet is
    // measured or its focus target read.
    if (sheet) revealSheetContent(sheet);
    present(sheet);
    if (!sheet) {
      borrowed = null;
      onSheetsClosed();
      const focus = returnFocus;
      returnFocus = null;
      // Focus that moved elsewhere meanwhile stays where it went.
      const closedWith = documentRef.activeElement;
      const pending = ++focusReturns;
      afterPublish(() => {
        if (pending !== focusReturns) return;
        if (documentRef.activeElement !== closedWith) return;
        if (focus && focus !== body && body.contains?.(focus)) focus.focus?.();
      });
      return;
    }
    for (const panelId of MOBILE_SHEET_PANELS[sheet])
      if (isCollapsed(panelId))
        setPanelCollapsed(panelId, false, BORROW_OPTIONS);
    borrowed.applied = panelStates();
    // Rail layout settles on a later frame; what it does is part of opening.
    const opening = (borrowed.opening ?? 0) + 1;
    borrowed.opening = opening;
    const opened = borrowed;
    requestFrame?.(() => {
      if (borrowed === opened && opened.opening === opening)
        opened.applied = panelStates();
    });
    measureSheet();
    // Expanding Context replaces its folded title button. Choose a control
    // after that render, unless focus or the sheet has already moved on.
    const openedWith = documentRef.activeElement;
    afterPublish(() => {
      if (borrowed !== opened || opened.opening !== opening) return;
      const active = documentRef.activeElement;
      if (
        active === openedWith ||
        (active === body && !body.contains(openedWith))
      )
        sheetFocusTarget(sheet)?.focus?.();
    });
  };

  const tabFor = (sheet) =>
    [
      ...(element('mobile-tab-bar')?.querySelectorAll('[data-mobile-sheet]') ??
        []),
    ].find((button) => button.dataset.mobileSheet === sheet);

  const onMedia = (matches) => {
    if (matches) {
      body.classList.add(MOBILE_SHELL_CLASS);
      // Lets the page draw under the notch and system bars; the shell's CSS
      // keeps its chrome clear of them.
      if (viewport && !/viewport-fit\s*=/.test(viewportContent || ''))
        viewport.setAttribute(
          'content',
          `${viewportContent || ''}, viewport-fit=cover`,
        );
      // An open sheet puts the dock away, so the sheet height follows the
      // rails and the view switcher.
      for (const node of [...rails, viewSwitcher].filter(Boolean))
        resize?.observe(node);
      publishChrome();
      measureSheet();
      measureKeyboard();
    } else {
      // Crossing to desktop closes the sheet, which puts its panels back.
      setSheet(null);
      body.classList.remove(MOBILE_SHELL_CLASS);
      present(null);
      reportCover(0);
      resize?.disconnect();
      clearKeyboard();
      if (viewport && viewportContent !== null)
        viewport.setAttribute('content', viewportContent);
    }
  };

  const media =
    typeof matchMedia === 'function'
      ? matchMedia(MOBILE_SHELL_MEDIA_QUERY)
      : null;
  onMedia(Boolean(media?.matches));
  const onChange = (event) => onMedia(event.matches);
  if (media?.addEventListener) {
    media.addEventListener('change', onChange);
    removers.push(() => media.removeEventListener('change', onChange));
  }

  // A tap on the map that opens a sheet (a camera picked on the globe) ends with
  // the browser's click, which lands on the backdrop the sheet just put under
  // the finger: that click is the tap's, not a press on the backdrop. A click a
  // script makes has no press of its own and closes the sheet as before.
  listen(
    documentRef,
    'pointerdown',
    () => {
      pressing = true;
      openedByPress = false;
    },
    { capture: true, passive: true },
  );
  listen(documentRef, 'click', (event) => {
    const target = event.target;
    const endsOpeningPress = openedByPress;
    pressing = false;
    openedByPress = false;
    if (target?.id === 'mobile-sheet-backdrop') {
      if (!endsOpeningPress) setSheet(null);
      return;
    }
    const button = target?.closest?.('[data-mobile-sheet]');
    if (!button || !element('mobile-tab-bar')?.contains(button)) return;
    event.preventDefault();
    const sheet = nextSheet(currentSheetOf(body), button.dataset.mobileSheet);
    // Closing from the tab bar returns focus to the tab that was pressed.
    if (!sheet) returnFocus = button;
    setSheet(sheet);
  });
  // Touch events let native scrolling continue until a downward pull at the
  // top is intentional. Pointer capture/touch-action:none would also seize
  // ordinary vertical scrolling inside the borrowed panels.
  const sheetRoot = (target, sheet) => {
    // Visual lives in the left stack, as Layers does.
    const root =
      sheet === 'layers' || sheet === 'more'
        ? element('left-panel-stack')
        : element('right-context-rail');
    return root?.contains(target) ? root : undefined;
  };
  const scrolled = (target, root) => {
    for (let node = target; node; node = node.parentElement) {
      if (node.scrollTop > 0) return true;
      if (node === root) break;
    }
    return false;
  };
  listen(
    documentRef,
    'touchstart',
    (event) => {
      swipe = null;
      const sheet = currentSheetOf(body);
      const target = event.target;
      if (
        !sheet ||
        !body.classList.contains(MOBILE_SHELL_CLASS) ||
        event.defaultPrevented ||
        event.touches.length !== 1 ||
        target?.closest?.(
          'button, a, input, select, textarea, label, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="button"]',
        )
      )
        return;
      const root = sheetRoot(target, sheet);
      if (!root) return;
      // A card that can step back takes a rightward swipe even scrolled down.
      const back = sheet === 'context' && canStepBack();
      const atTop = !scrolled(target, root);
      if (!atTop && !back) return;
      const touch = event.touches[0];
      swipe = {
        sheet,
        target,
        root,
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        claimed: false,
        atTop,
        back,
      };
    },
    { passive: true },
  );
  listen(
    documentRef,
    'touchmove',
    (event) => {
      if (!swipe) return;
      const touch = event.touches[0];
      if (
        event.defaultPrevented ||
        event.touches.length !== 1 ||
        touch.identifier !== swipe.id ||
        currentSheetOf(body) !== swipe.sheet ||
        ((swipe.claimed === 'close' || !swipe.back) &&
          scrolled(swipe.target, swipe.root))
      ) {
        swipe = null;
        return;
      }
      const dx = touch.clientX - swipe.x;
      const dy = touch.clientY - swipe.y;
      if (!swipe.claimed) {
        // Claim direction before the browser crosses its native scroll slop.
        // Android can make the next move non-cancelable after a ~9px first move.
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 4) return;
        // Back runs with the reading direction: rightward, leftward in RTL.
        const ahead = isRtl() ? -dx : dx;
        const rightward = swipe.back && ahead > Math.abs(dy) * 1.25;
        const pull =
          swipe.atTop &&
          dy > Math.abs(dx) * 1.25 &&
          !scrolled(swipe.target, swipe.root);
        if ((!rightward && !pull) || !event.cancelable) {
          swipe = null;
          return;
        }
        swipe.claimed = rightward ? 'back' : 'close';
      }
      // Cancelling only the claimed pull leaves taps, sliders and normal scroll
      // native, and suppresses the synthetic click at the end of a dismissal.
      event.preventDefault();
    },
    { passive: false },
  );
  listen(
    documentRef,
    'touchend',
    (event) => {
      const pull = swipe;
      swipe = null;
      if (!pull?.claimed || event.touches.length) return;
      const touch = [...event.changedTouches].find(
        (item) => item.identifier === pull.id,
      );
      if (!touch || currentSheetOf(body) !== pull.sheet) return;
      if (pull.claimed === 'back') {
        const across = (touch.clientX - pull.x) * (isRtl() ? -1 : 1);
        if (across >= 64 && across > Math.abs(touch.clientY - pull.y) * 1.25)
          stepBack();
        return;
      }
      const dx = Math.abs(touch.clientX - pull.x);
      const dy = touch.clientY - pull.y;
      if (dy < 64 || dy <= dx * 1.25) return;
      returnFocus = tabFor(pull.sheet) ?? returnFocus;
      setSheet(null);
    },
    { passive: true },
  );
  listen(
    documentRef,
    'touchcancel',
    () => {
      swipe = null;
    },
    { passive: true },
  );
  // Bubble phase, so fields cancelling an edit, lightboxes, viewers and tools
  // take Escape first; panels yield it to the sheet (PanelChrome), and an open
  // dialog keeps its own native close.
  listen(documentRef, 'keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    const sheet = currentSheetOf(body);
    if (!sheet || documentRef.querySelector('dialog[open]')) return;
    event.preventDefault();
    returnFocus = tabFor(sheet) ?? returnFocus;
    setSheet(null);
  });

  if (typeof MutationObserverImpl === 'function') {
    const observer = new MutationObserverImpl(() => {
      const sheet = currentSheetOf(body);
      if (sheet && sheetBlocked(body)) setSheet(null);
    });
    observer.observe(body, { attributes: true, attributeFilter: ['class'] });
    removers.push(() => observer.disconnect());
  }

  return {
    setSheet,
    getSheet: () => currentSheetOf(body),
    /**
     * The collapsed state to share for a panel a sheet borrowed: its state
     * before the sheets, or the user's own change since. Undefined otherwise.
     */
    sharedCollapsed(panelId) {
      if (!borrowed?.before.has(panelId)) return undefined;
      const now = prefersCollapsed(panelId);
      return now !== borrowed.applied.get(panelId)
        ? now
        : borrowed.before.get(panelId);
    },
    destroy() {
      setSheet(null);
      focusReturns += 1;
      for (const remove of removers.splice(0)) remove();
      body.classList.remove(MOBILE_SHELL_CLASS);
      body.removeAttribute(MOBILE_SHEET_ATTR);
      body.style.removeProperty('--mobile-sheet-height');
      body.style.removeProperty('--mobile-sheet-cover');
      body.style.removeProperty('--mobile-view-switcher-height');
      reportCover(0);
      clearKeyboard();
      if (viewport && viewportContent !== null)
        viewport.setAttribute('content', viewportContent);
      publish(null);
    },
  };
}
