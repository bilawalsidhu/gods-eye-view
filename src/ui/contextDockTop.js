/**
 * Expanded Context fits between the top row and the Tactical HUD corners.
 * Measure only the chrome that crosses the column's horizontal span.
 */
const GAP = 8;
// In compact mode the header scrolls with the cards. Leave room for one
// 28px control, 4px of padding and a 1px border on each side.
const CONTEXT_DOCK_MIN_HEIGHT = 28 + 2 * (4 + 1);

/**
 * Set the expanded column's measured insets for context-dock.css.
 * Clear them when the column collapses.
 * @param {Document} [doc]
 */
export function placeContextDockTop(doc = globalThis.document) {
  const body = doc?.body;
  if (!body) return;
  // Measure the usual position, even after a previous compact layout.
  const actions = doc.getElementById('top-center-actions');
  actions?.style.removeProperty('translate');
  const rail = doc.getElementById('right-context-rail');
  const column =
    body.classList.contains('context-docked') && rail?.getBoundingClientRect();
  if (!column?.width) {
    body.style.removeProperty('--context-dock-top');
    body.style.removeProperty('--context-dock-readout');
    return;
  }
  const crossing = (element) => {
    if (!element || element.closest?.('[hidden]')) return;
    if (
      element.checkVisibility?.({
        opacityProperty: true,
        visibilityProperty: true,
      }) === false
    )
      return;
    const rect = element.getBoundingClientRect();
    if (
      rect.width &&
      rect.height &&
      rect.right > column.left &&
      rect.left < column.right
    )
      return rect;
  };
  const view = doc.defaultView ?? globalThis;
  const row = crossing(actions);
  const style = crossing(doc.querySelector('#style-indicator'));
  const bottom = Math.max(row?.bottom ?? 0, style?.bottom ?? 0);
  // The column moves to the left in RTL. The readout's top already
  // includes the dock and timeline lift, and moves as AIS lines wrap.
  let readout = 0;
  if (doc.documentElement.classList.contains('hud-tactical-active')) {
    for (const corner of doc.querySelectorAll(
      '#intel-hud .hud-bottom-left, #intel-hud .hud-bottom-right',
    )) {
      const rect = crossing(corner);
      if (rect) readout = Math.max(readout, view.innerHeight - rect.top + GAP);
    }
  }
  if (readout) {
    const value = `${Math.ceil(readout)}px`;
    if (body.style.getPropertyValue('--context-dock-readout') !== value)
      body.style.setProperty('--context-dock-readout', value);
  } else body.style.removeProperty('--context-dock-readout');
  const base =
    parseFloat(
      view
        .getComputedStyle?.(doc.documentElement)
        ?.getPropertyValue('--context-dock-top'),
    ) || 0;
  const top = Math.ceil(bottom + GAP);
  // The rail's minimum height can push its box below the dock's inset.
  const inset = parseFloat(view.getComputedStyle(rail).bottom) || 0;
  const floor = view.innerHeight - inset;
  if (bottom && top > base && floor - top >= CONTEXT_DOCK_MIN_HEIGHT) {
    const value = `${top}px`;
    if (body.style.getPropertyValue('--context-dock-top') !== value)
      body.style.setProperty('--context-dock-top', value);
  } else {
    body.style.removeProperty('--context-dock-top');
    // If even one Context control cannot fit below the globe actions,
    // keep the row beside the column instead. Its last button is Reset.
    if (
      row &&
      row.bottom > base &&
      row.top < Math.max(floor, base + CONTEXT_DOCK_MIN_HEIGHT)
    ) {
      const shift =
        doc.documentElement.dir === 'rtl'
          ? column.right + GAP - row.left
          : column.left - GAP - row.right;
      actions.style.setProperty('translate', `${shift}px`);
    }
  }
}
