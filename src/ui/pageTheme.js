/**
 * @module ui/pageTheme
 * @description The page's theme, `data-theme` on the root: the one a link asks
 * for (`?theme=ember`), else the one kept from an earlier visit. A page
 * imports this before anything else, so its first frame is in the theme. The
 * stylesheets and the globe's cards follow the attribute as it changes.
 */

/** Every theme but the page's own look, which has no name. */
export const PAGE_THEMES = Object.freeze([
  'slate',
  'graphite',
  'ember',
  'orchid',
]);

/** Each theme's name, its own in every language. */
export const PAGE_THEME_NAMES = Object.freeze({
  slate: 'Slate',
  graphite: 'Graphite',
  ember: 'Ember',
  orchid: 'Orchid',
});

const STORAGE_KEY = 'gev:theme:v1';
const known = (name) => (PAGE_THEMES.includes(name) ? name : '');

function show(name) {
  const page = globalThis.document?.documentElement;
  if (!page) return;
  if (name) page.dataset.theme = name;
  else delete page.dataset.theme;
}

/** The theme shown now, or '' for the page's own look. */
export function getPageTheme() {
  return known(globalThis.document?.documentElement?.dataset?.theme);
}

/** Show a theme at once and keep it for the next visit; '' is the page's own look. */
export function setPageTheme(name) {
  const theme = known(name);
  show(theme);
  try {
    if (theme) globalThis.localStorage?.setItem(STORAGE_KEY, theme);
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    // Without storage the choice lasts as long as the page.
  }
  try {
    // A reload would show the link's theme again.
    const url = new URL(globalThis.location.href);
    if (url.searchParams.has('theme')) {
      url.searchParams.delete('theme');
      globalThis.history.replaceState(globalThis.history.state, '', url.href);
    }
  } catch {
    // Without an address there is no link to drop.
  }
  return theme;
}

function kept() {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY);
  } catch {
    return '';
  }
}

const asked = new URLSearchParams(globalThis.location?.search ?? '').get(
  'theme',
);
const first = known(asked) || known(kept());
if (first) show(first);
