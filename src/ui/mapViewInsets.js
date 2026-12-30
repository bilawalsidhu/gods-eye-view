/** The panels that sit over the map; each child is measured on its own. */
const MAP_PANEL_SELECTORS = Object.freeze([
  '#left-panel-stack > *',
  '#right-context-rail > *',
  '#command-dock > *',
  // Chat beside the dock, where it covers the start-side panels or sits
  // under them.
  "#gev-voice-control [data-beside-dock]:not([data-beside-dock='bar'])",
]);

/**
 * The CSS pixels the open panels cover on each side of the map canvas, for
 * framing a place in the part they leave clear. Each panel counts against
 * the canvas edge it takes the smallest share of the canvas to keep clear
 * of: a side rail against its side, a bar or a phone sheet along the bottom
 * against the bottom.
 * @param {{ left: number, top: number, right: number, bottom: number }} canvas
 *   The canvas's client rect.
 * @param {Document} [doc]
 * @returns {{ left: number, right: number, top: number, bottom: number }}
 */
export function mapViewInsets(canvas, doc = globalThis.document) {
  const insets = { left: 0, right: 0, top: 0, bottom: 0 };
  if (!canvas || !doc?.querySelectorAll) return insets;
  const view = doc.defaultView;
  for (const element of doc.querySelectorAll(MAP_PANEL_SELECTORS.join(','))) {
    const style = view?.getComputedStyle?.(element);
    if (style && (style.display === 'none' || style.visibility === 'hidden'))
      continue;
    const rect = element.getBoundingClientRect?.();
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) continue;
    if (
      rect.right <= canvas.left ||
      rect.left >= canvas.right ||
      rect.bottom <= canvas.top ||
      rect.top >= canvas.bottom
    )
      continue;
    const width = canvas.right - canvas.left;
    const height = canvas.bottom - canvas.top;
    const cost = {
      left: rect.right - canvas.left,
      right: canvas.right - rect.left,
      top: rect.bottom - canvas.top,
      bottom: canvas.bottom - rect.top,
    };
    const share = (key) =>
      cost[key] / (key === 'left' || key === 'right' ? width : height);
    const side = Object.keys(cost).reduce((a, b) =>
      share(b) < share(a) ? b : a,
    );
    insets[side] = Math.max(insets[side], cost[side]);
  }
  return insets;
}
