// src/ui/iconFont.js — whether the page's icon font drew.
//
// Every icon is a ligature of one web font (index.html): the element's text
// is the glyph's name, and without the font it shows that name as a word. The
// page starts under `<html data-icons-pending>`, whose style (kit.css) keeps
// each icon an empty box of its own size. watchIconFont lifts that once the
// font has loaded, and marks the page `data-icons-missing` where it has not
// (a network that blocks the font host), so the icons stay boxes there.

const ICON_FONT = '20px "Material Symbols Outlined"';
// A glyph the app always loads: the close button's.
const PROBE = 'close';

/**
 * Settle the page's icon state; resolves true once the font has loaded and
 * false where it is missing.
 * @param {Document} [doc]
 * @returns {Promise<boolean>}
 */
export function watchIconFont(doc = globalThis.document) {
  const root = doc?.documentElement;
  if (!root) return Promise.resolve(false);
  const settle = (loaded) => {
    root.removeAttribute('data-icons-pending');
    root.toggleAttribute('data-icons-missing', !loaded);
    return loaded;
  };
  // A browser that cannot say shows its icons as a page without this would.
  if (typeof doc.fonts?.load !== 'function')
    return Promise.resolve(settle(true));
  // No face at all (the stylesheet never arrived) resolves empty; a face
  // whose file did not arrive rejects.
  return Promise.resolve()
    .then(() => doc.fonts.load(ICON_FONT, PROBE))
    .then(
      (faces) => settle(faces.length > 0),
      () => settle(false),
    );
}
