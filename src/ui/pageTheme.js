/**
 * @module ui/pageTheme
 * @description The theme a link asks for (`?theme=ember`), set on the root.
 * The globe's cards read their look as their module loads, so a page imports
 * this before anything else. A name no stylesheet has changes nothing.
 */
const page = globalThis.document?.documentElement;
const theme = new URLSearchParams(globalThis.location?.search ?? '').get(
  'theme',
);
if (page && /^[a-z]{1,24}$/.test(theme ?? '')) page.dataset.theme = theme;
