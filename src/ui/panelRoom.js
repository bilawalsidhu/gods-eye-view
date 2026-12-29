// The space kept between the open panels of the two sides.
const GAP = 8;

const openPanel = (stack) =>
  stack?.querySelector(
    ':scope > [data-panel-id]:not(.collapsed):not([hidden])',
  ) ?? null;

/** Whether `panel` stands on the window's left: its right edge faces in. */
const onLeft = (rect, width) => rect.left + rect.right < width;
/** How far `panel` reaches in from its own side of the window. */
const reach = (rect, width) =>
  onLeft(rect, width) ? rect.right : width - rect.left;

/**
 * Keep the open panels of the two sides off each other. Where a window (a
 * tablet held upright) has no room for both, the one opened last stays and
 * the other folds; it comes back once the window has room again or the one
 * that stayed closes. The fold is `accordion-collapsed`: presentation only,
 * so saved and shared preferences still report the panel as open.
 */
export class PanelRoom {
  /** The panel this folded and how far in it reaches, or null. */
  held = null;

  /** Let go of the fold without opening it: another layout owns the panels. */
  release() {
    this.held = null;
  }

  /** Whether `panel` is closed only for want of room. */
  holds(panel) {
    return this.held?.panel === panel;
  }

  /**
   * @param {object} options
   * @param {HTMLElement} options.left The left side's stack.
   * @param {HTMLElement} options.right The right side's stack.
   * @param {number} options.width The window's width.
   * @param {HTMLElement|null} [options.latest] The stack a panel last opened
   *   in; the right one keeps its panel where none has.
   * @param {Function} options.present `(panel, {collapsed, auto})`.
   */
  settle({ left, right, width, latest = null, present }) {
    // The person has since closed it, or opened it themselves.
    if (this.held && !this.held.panel.classList.contains('accordion-collapsed'))
      this.held = null;
    const panels = [openPanel(left), openPanel(right)];
    if (this.held) {
      const { panel, extent } = this.held;
      const side = panel.parentElement === left ? 0 : 1;
      const other = panels[1 - side];
      if (!panels[side]) {
        const rect = other?.getBoundingClientRect();
        if (rect && extent + GAP + reach(rect, width) > width) return;
        this.held = null;
        present(panel, { collapsed: false, auto: null });
        return;
      }
      // Another panel has opened on its side and takes its place.
      this.held = null;
    }
    if (!panels[0] || !panels[1]) return;
    const rects = panels.map((panel) => panel.getBoundingClientRect());
    if (!rects[0].width || !rects[1].width) return;
    const extents = rects.map((rect) => reach(rect, width));
    if (extents[0] + GAP + extents[1] <= width) return;
    const side = latest === left ? 1 : 0;
    const panel = panels[side];
    this.held = { panel, extent: extents[side] };
    present(panel, { collapsed: true, auto: 'accordion' });
  }
}
