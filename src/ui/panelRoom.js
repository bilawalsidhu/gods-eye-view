// The space kept between the open panels of the two sides.
const GAP = 8;

const openPanel = (stack) =>
  stack?.querySelector(
    ':scope > [data-panel-id]:not(.collapsed):not([hidden])',
  ) ?? null;

/**
 * Keep the open panels of the two sides off each other. Where a window (a
 * tablet held upright) has no room for both, the one opened last stays and
 * the other folds; it comes back once the window has room again or the one
 * that stayed closes. The fold is `accordion-collapsed`: presentation only,
 * so saved and shared preferences still report the panel as open.
 */
export class PanelRoom {
  /** The panel this folded and the window width both need, or null. */
  held = null;

  /** Let go of the fold without opening it: another layout owns the panels. */
  release() {
    this.held = null;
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
      const { panel, need } = this.held;
      const other = panels[panel.parentElement === left ? 1 : 0];
      if (other && width < need) return;
      this.held = null;
      present(panel, { collapsed: false, auto: null });
      return;
    }
    if (!panels[0] || !panels[1]) return;
    const [a, b] = panels
      .map((panel) => panel.getBoundingClientRect())
      .sort((one, two) => one.left - two.left);
    if (!a.width || !b.width) return;
    const short = a.right + GAP - b.left;
    if (short <= 0) return;
    const panel = latest === left ? panels[1] : panels[0];
    this.held = { panel, need: Math.ceil(width + short) };
    present(panel, { collapsed: true, auto: 'accordion' });
  }
}
