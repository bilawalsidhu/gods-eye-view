/**
 * @module ui/creditsView
 * @description The unified attribution line (`#gev-credits`) and split
 * "Map & Data Sources" drawer (`#gev-credits-panel`) shared by every renderer
 * (Cesium and WorldFX). Each credit is plain data
 * (`src/render/contract/credits.d.ts`): inline credits sit in a single quiet
 * line at the bottom left with predictable width and a hover/focus popover for
 * long supplier lists; active view credits and startup catalog feeds open in
 * separate sections of the drawer.
 */
import { h, render as renderVue } from 'vue';
import { findCredits } from '../render/rendererOf.js';
import { getLocale, onLocaleChange } from '../i18n/index.js';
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
        onKeydown,
        onPopoverChange,
      }),
      host,
    );

  const onDocumentPointerDown = (event) => {
    if (!open) return;
    const target = event.target;
    if (elements.panel?.contains(target) || elements.bar?.contains(target)) {
      return;
    }
    setOpen(false);
  };

  const syncOutsideListener = () => {
    doc.removeEventListener('pointerdown', onDocumentPointerDown, true);
    if (open) doc.addEventListener('pointerdown', onDocumentPointerDown, true);
  };

  const setOpen = (next, { focus = false } = {}) => {
    open = next;
    if (open) popoverOpen = false;
    paint();
    syncOutsideListener();
    if (open) elements.close?.focus();
    else if (focus) elements.expand?.focus();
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
    setOpen(!open);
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
  // Escape in the open list closes it (it takes focus as it opens).
  function onKeydown(event) {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    // Global Escape listeners would also drop the flight behind the drawer.
    event.stopPropagation();
    setOpen(false, { focus: true });
  }

  paint();
  render(credits.list());
  const offChange = credits.on('change', render);
  // The view words its text again in the new locale, as it renders.
  const offLocale = onLocaleChange(paint);
  return () => {
    doc.removeEventListener('pointerdown', onDocumentPointerDown, true);
    offChange();
    offLocale();
    renderVue(null, host);
  };
}
