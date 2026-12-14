/** Index of the chapter playing at a wall position (milliseconds). */
export function chapterAt(story, w) {
  let k = 0;
  story.chapters.forEach((c, i) => {
    if (w >= c.wallMs) k = i;
  });
  return k;
}

/**
 * Where GEV's credit line sits while Stories is open: inside the map's bottom
 * left, clear of Explore's desktop feed when that covers the map's left side
 * (on a phone the feed is a sheet below the map). Null when there is no map,
 * so GEV's own placement applies.
 * @param {{map?: DOMRect|null, feed?: DOMRect|null, width: number, height: number}} view
 * @returns {{bottom: number, left: number} | null} Pixels from the window's bottom and left.
 */
export function creditPlacement({ map, feed, width, height }) {
  if (!map?.width) return null;
  const besideFeed =
    !!feed?.width &&
    feed.left <= map.left + 1 &&
    feed.right < map.right &&
    feed.top < map.bottom - 1 &&
    feed.bottom >= map.bottom - 1;
  const gap = width <= 720 ? 10 : 24;
  return {
    bottom: Math.max(0, height - map.bottom) + 6,
    left: besideFeed ? feed.right + 14 : map.left + gap,
  };
}

/**
 * The controls in GEV's top-right corner: the ACTIVE STYLE readout
 * (`#style-indicator`) and any element marked with `data-stories-corner`.
 * @param {Document|Element} root Where to look.
 * @returns {Element[]}
 */
export function cornerControls(root) {
  return [
    root.querySelector('#style-indicator'),
    ...root.querySelectorAll('[data-stories-corner]'),
  ].filter(Boolean);
}

/**
 * In LTR the Stories button sits just left of the leftmost visible control
 * in GEV's top-right corner — the ACTIVE STYLE readout, or an element marked
 * with `data-stories-corner` (with or beside the readout) — top-aligned with
 * it.
 * Where none of those shows (GEV's phone layout, whose top row of icon
 * buttons spans the corner), it goes icon-only just under the right-hand
 * column of corner actions, aligned with its right edge. RTL mirrors both
 * placements. The returned `right` is the logical inline-end inset.
 * @param {Array<DOMRect|null|undefined>} corner The corner controls' boxes.
 * @param {number} width The window's width.
 * @param {DOMRect|null} [column] The corner-actions column's box.
 * @param {boolean} [rtl] Whether the corner is on the left.
 * @param {number} [buttonWidth] The rendered button width.
 * @returns {{top: number, right: number, compact?: boolean}} Pixels from
 *   the top and inline end, `compact` for the icon-only button.
 */
export function entryPlacement(
  corner,
  width,
  column = null,
  rtl = false,
  buttonWidth = 110,
) {
  const shown = corner.filter((r) => r && r.width > 0 && r.height > 0);
  if (shown.length) {
    const inset = (r) => (rtl ? r.right : width - r.left);
    const edge = shown.reduce((a, b) => (inset(b) > inset(a) ? b : a));
    return {
      top: edge.top,
      right: clampInset(inset(edge) + 10, width, buttonWidth),
    };
  }
  if (column && column.width > 0 && column.height > 0)
    return {
      top: Math.round(column.bottom + 8),
      right: Math.round(rtl ? column.left : width - column.right),
      compact: true,
    };
  return { top: 14, right: 14 };
}

/**
 * Where the first-visit card sits on a desktop page: beside the Stories
 * button, to its left and top-aligned with it, and left of the HUD's
 * top-right readout (the clock) too, which sits just under the corner. So
 * the card covers neither the clock nor the panels below the button. (A
 * phone docks the card above its search bar instead: stories-entry.css.)
 * @param {{top: number, right: number}} entry The button's placement.
 * @param {number} buttonWidth The button's width.
 * @param {DOMRect|null|undefined} readout The HUD readout's box, if it shows.
 * @param {number} width The window's width.
 * @param {boolean} [rtl] Whether the corner is on the left.
 * @param {object} [layout] Measured card size and other occupied boxes.
 * @returns {{top: number, right: number, blocked?: boolean}} Logical placement.
 */
export function popPlacement(
  entry,
  buttonWidth,
  readout,
  width,
  rtl = false,
  layout = {},
) {
  const button = width - entry.right - buttonWidth;
  const left =
    readout && readout.width > 0 && readout.height > 0
      ? Math.min(button, rtl ? width - readout.right : readout.left)
      : button;
  const { size = 300, height = 0, obstacles = [] } = layout;
  const top = entry.top;
  let right = clampInset(Math.round(width - left + 12), width, size);
  // Walk inward past any drawer that reaches this row. The clock stays
  // physically right in RTL, so it can also bound the far side of the gap.
  const boxes = obstacles
    .filter(
      (r) => r.width && r.height && r.top < top + height && r.bottom > top,
    )
    .map((r) => (rtl ? [r.left, r.right] : [width - r.right, width - r.left]))
    .sort(([a], [b]) => a - b);
  for (const [near, far] of boxes) {
    if (right < far + 8 && right + size > near - 8) right = Math.ceil(far + 8);
  }
  if (right + size > width - 12) return { top, right: 12, blocked: true };
  return { top, right };
}

function clampInset(offset, width, size) {
  return Math.max(12, Math.min(offset, width - size - 12));
}
