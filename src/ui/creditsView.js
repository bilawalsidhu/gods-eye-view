/**
 * @module ui/creditsView
 * @description The unified attribution line (`#gev-credits`) and native modal
 * "Map & Data Sources" dialog (`#gev-credits-panel`) shared by every renderer
 * (Cesium and WorldFX). Each credit is plain data
 * (`src/render/contract/credits.d.ts`): inline credits sit in a single quiet
 * line at the bottom left with predictable width and a hover/focus popover for
 * long supplier lists; active view credits and startup catalog feeds open in
 * separate sections of the modal dialog.
 */
import { h, render as renderVue } from 'vue';
import { findCredits } from '../render/rendererOf.js';
import { getLocale, onLocaleChange } from '../i18n/index.js';
import { isVisibleDialogElement } from './contextEvents.js';
import CreditsView from './credits/CreditsView.vue';

const PANEL_ID = 'gev-credits-panel';
const ESRI_LEAD_RE = /^(Powered by Esri)\s*[—–-]\s*(?:Source:\s*)?(.+)$/i;

/** The credits once each, in order: the same text and link are one. */
function distinct(list) {
  const seen = new Set();
  return list.filter((credit) => {
    const key = `${credit?.text ?? ''}\u0000${credit?.href ?? ''}`;
    if (!credit?.text || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const CREDIT_FIELDS = [
  'text',
  'href',
  'linkText',
  'logoUrl',
  'inline',
  'catalog',
];

/** Whether two credit lists show the same, credit for credit, in order. */
function sameCredits(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++)
    for (const field of CREDIT_FIELDS)
      if (a[i][field] !== b[i][field]) return false;
  return true;
}

/**
 * Split inline credits into pinned marks (logos, linked credits, and Esri's
 * mandatory "Powered by Esri" lead) and trailing plain-text supplier strings
 * that share the predictable-width truncated slot and its full hover popover.
 */
export function partitionInlineCredits(inline) {
  const pinned = [];
  const suppliers = [];
  const logoNames = new Set();
  for (const credit of inline) {
    if (!credit.logoUrl) continue;
    const norm = credit.text.trim().toLowerCase();
    logoNames.add(norm);
    if (norm === 'google maps') logoNames.add('google');
  }
  const seenSuppliers = new Set();
  const pushSupplier = (text) => {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return;
    const norm = trimmed.toLowerCase();
    if (seenSuppliers.has(norm) || logoNames.has(norm)) return;
    seenSuppliers.add(norm);
    suppliers.push(trimmed);
  };

  for (const credit of inline) {
    if (credit.logoUrl || credit.href) {
      pinned.push(credit);
      continue;
    }
    const esriMatch = ESRI_LEAD_RE.exec(credit.text.trim());
    if (esriMatch) {
      pinned.push({ text: esriMatch[1], inline: true, pinned: true });
      pushSupplier(esriMatch[2]);
      continue;
    }
    pushSupplier(credit.text);
  }
  return { pinned, suppliers };
}

/**
 * Show `viewer`'s renderer credits at the bottom left of `root`'s page.
 * @param {object} viewer The scene object, bound to its renderer.
 * @param {{root?: HTMLElement}} [options] Where the line goes (the body).
 * @returns {() => void} Removes it.
 */
export function mountCreditsView(viewer, { root = document.body } = {}) {
  const credits = findCredits(viewer);
  if (!credits || !root) return () => {};
  const doc = root.ownerDocument;
  const win = doc.defaultView ?? globalThis;
  // The view teleports the line and the list to the end of `root`; this
  // host, never in the page, holds only its place.
  const host = doc.createElement('div');
  const elements = {};
  let inline = [];
  let listed = [];
  let active = [];
  let catalog = [];
  /** The credits drawn last, once each, as `render` was given them. */
  let drawn = null;
  let open = false;
  let popoverOpen = false;
  /** What had focus as the list opened, which it goes back to as it closes. */
  let returnFocus = null;

  const paint = () =>
    renderVue(
      h(CreditsView, {
        to: root,
        panelId: PANEL_ID,
        inline,
        listed,
        active,
        catalog,
        open,
        popoverOpen,
        locale: getLocale(),
        elements,
        onExpand,
        onClose,
        onPopoverChange,
      }),
      host,
    );

  const blockBackground = (event) => {
    if (!open || elements.expand?.contains(event.target)) return false;
    const panel = elements.panel;
    if (panel?.contains(event.target)) {
      // Native backdrop events target the dialog itself, outside its box.
      if (event.target !== panel || event.clientX == null) return false;
      const { left, right, top, bottom } = panel.getBoundingClientRect();
      if (
        event.clientX >= left &&
        event.clientX < right &&
        event.clientY >= top &&
        event.clientY < bottom
      )
        return false;
    }
    // Modified wheel gestures can zoom the page without reaching the map.
    if (event.type !== 'wheel' || !event.ctrlKey) event.preventDefault();
    event.stopPropagation();
    return true;
  };

  let endDismissPress = null;
  const onWindowPointerDown = (event) => {
    if (!blockBackground(event)) return;
    setOpen(false, { focus: true });

    // Cancelling pointerdown alone still lets the page receive the click.
    const options = { capture: true, passive: false };
    const types = [
      'mousedown',
      'pointermove',
      'pointerup',
      'pointercancel',
      'mouseup',
      'touchstart',
      'touchmove',
      'touchend',
      'contextmenu',
      'click',
      'auxclick',
    ];
    let timer;
    const finish = () => {
      win.clearTimeout(timer);
      for (const type of types) win.removeEventListener(type, swallow, true);
      win.removeEventListener('pointerdown', finish, true);
      win.removeEventListener('keydown', finish, true);
      endDismissPress = null;
    };
    endDismissPress = finish;
    const swallow = (next) => {
      if (
        next.type === 'click' &&
        next.detail === 0 &&
        !(event.pointerId != null && next.pointerId === event.pointerId)
      )
        return;
      if (
        event.pointerId != null &&
        next.pointerId != null &&
        next.pointerId !== event.pointerId
      )
        return;
      // An embedded player may have received the release. The next hover
      // already belongs to the page, so end the dismissal before it lands.
      if (next.type === 'pointermove' && next.buttons === 0) {
        finish();
        return;
      }
      next.preventDefault();
      next.stopPropagation();
      if (
        next.type === 'click' ||
        next.type === 'auxclick' ||
        next.type === 'pointercancel'
      )
        finish();
      else if (next.type === 'pointerup') timer = win.setTimeout(finish, 350);
    };
    for (const type of types) win.addEventListener(type, swallow, options);
    win.addEventListener('pointerdown', finish, options);
    win.addEventListener('keydown', finish, options);
  };

  // The open list is modal: Escape anywhere closes it, and Tab and Shift+Tab
  // go round its own controls. It listens on the window so Stories' keyboard
  // guard cannot stop its keys; Stories' Escape skips while an outside modal
  // is open.
  const onWindowKeydown = (event) => {
    if (!open) return;
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false, { focus: true });
    } else if (event.key === 'Tab') {
      trapTab(event);
    } else if (!elements.panel?.contains(event.target)) {
      event.preventDefault();
    }
  };

  const focusPanel = () =>
    (elements.close ?? elements.panel)?.focus({ preventScroll: true });
  const onFocusIn = (event) => {
    if (open && !elements.panel?.contains(event.target)) focusPanel();
  };

  const setListeners = (enabled) => {
    const method = enabled ? 'addEventListener' : 'removeEventListener';
    win[method]('pointerdown', onWindowPointerDown, true);
    for (const type of [
      'wheel',
      'pointermove',
      'touchstart',
      'touchmove',
      'click',
      'auxclick',
    ])
      win[method](type, blockBackground, { capture: true, passive: false });
    doc[method]('focusin', onFocusIn, true);
    win[method]('keydown', onWindowKeydown, true);
  };

  function trapTab(event) {
    const panel = elements.panel;
    const focusable = [
      ...(panel?.querySelectorAll(
        'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? []),
    ].filter((element) => !element.closest('[hidden]'));
    if (!focusable.length) {
      event.preventDefault();
      panel?.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const current = doc.activeElement;
    const inside = panel.contains(current);
    if (
      event.shiftKey
        ? !inside || current === first || current === panel
        : !inside || current === last
    ) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  const setOpen = (next, { focus = false } = {}) => {
    if (next && !open) {
      const active = doc.activeElement;
      returnFocus =
        active && active !== doc.body && !elements.panel?.contains(active)
          ? active
          : null;
    }
    open = next;
    if (open) popoverOpen = false;
    paint();
    setListeners(open);
    if (open) focusPanel();
    else if (focus) {
      // Where focus was, else the Data attribution button, else the line.
      for (const element of [returnFocus, elements.expand, elements.bar]) {
        if (
          !element?.isConnected ||
          element.matches(':disabled') ||
          element.closest('[hidden], [inert]') ||
          !isVisibleDialogElement(element)
        )
          continue;
        element.focus({ preventScroll: true });
        if (doc.activeElement === element) break;
      }
    }
    if (!open) returnFocus = null;
  };

  const render = (all) => {
    const { bar, line, panel } = elements;
    const focused = Boolean(panel?.contains(doc.activeElement));
    const shown = distinct(Array.isArray(all) ? all : []);
    // The renderer tells of a change when its own record of the credits
    // changes; the line is drawn again only when what it shows does.
    if (drawn && sameCredits(drawn, shown)) return;
    drawn = shown;
    inline = shown.filter((credit) => credit.inline);
    listed = shown.filter((credit) => !credit.inline);
    active = listed.filter((credit) => !credit.catalog);
    catalog = listed.filter((credit) => credit.catalog);
    paint();
    if (listed.length === 0 && open) {
      // Focus in the list goes back to the line, not to the page.
      setOpen(false);
      if (focused) (line?.querySelector('a') ?? bar)?.focus();
    } else if (focused && !panel?.contains(doc.activeElement)) {
      // A link that focus was on was redrawn: focus stays in the list.
      elements.close?.focus();
    }
  };

  function onExpand() {
    setOpen(!open, { focus: true });
  }
  function onClose() {
    setOpen(false, { focus: true });
  }
  function onPopoverChange(next) {
    if (open) next = false;
    if (popoverOpen === next) return;
    popoverOpen = next;
    paint();
  }

  paint();
  render(credits.list());
  const offChange = credits.on('change', render);
  // The view words its text again in the new locale, as it renders.
  const offLocale = onLocaleChange(paint);
  return () => {
    setListeners(false);
    endDismissPress?.();
    offChange();
    offLocale();
    renderVue(null, host);
  };
}
