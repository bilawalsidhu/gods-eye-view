// Knows when an element's box may have changed, so code that reads the box on
// every pointer move can read it once and reuse it until then, instead of
// forcing a layout on each move.
//
// A box changes when:
// - the element or an ancestor changes size (ResizeObserver);
// - the element or an ancestor changes an attribute (a class, an inline style
//   or a custom property in it, `hidden`, `dir`) or gains or loses a child,
//   or the element's own content changes (MutationObserver);
// - the viewport is resized, or the element or an ancestor scrolls;
// - a CSS transition or animation runs on the element, an ancestor, or a
//   descendant. While one runs the box changes every frame with no event at
//   all, so `moving()` is true and the box has to be read live.
//
// Without ResizeObserver or MutationObserver nothing can be known:
// `cacheable` is false and callers read the box live, as before.

/** Paint-only properties: a descendant animating these leaves the box alone. */
const PAINT_ONLY =
  /(^|-)color$|^(background|box-shadow|text-shadow|fill|stroke|filter|opacity|visibility|outline)/;

/**
 * @param {Window} win
 * @param {() => void} onChange Called whenever a watched box may have changed.
 * @returns {{
 *   cacheable: boolean,
 *   watch: (element: Element) => void,
 *   moving: (element: Element) => boolean,
 *   disconnect: () => void,
 * }}
 */
export function createLayoutWatch(win, onChange) {
  const cacheable =
    typeof win?.ResizeObserver === 'function' &&
    typeof win?.MutationObserver === 'function';
  if (!cacheable)
    return {
      cacheable,
      watch() {},
      moving: () => true,
      disconnect() {},
    };
  const doc = win.document;
  const changed = () => onChange();
  const sized = new win.ResizeObserver(changed);
  const ancestry = new win.MutationObserver(changed);
  const content = new win.MutationObserver(changed);
  /** Elements whose boxes are cached. */
  const watched = new Set();
  /** Elements whose content is observed, and nodes whose own changes are. */
  const contents = new WeakSet();
  const nodes = new WeakSet();
  /** Transitions and animations running now: element → their names. */
  const running = new Map();

  const related = (target) => {
    for (const element of watched)
      if (target.contains(element) || element.contains(target)) return true;
    return false;
  };
  const add = (target, name) => {
    const own = [...watched].some((element) => target.contains(element));
    // A descendant's colour or shadow does not move or size the box.
    if (!own && (PAINT_ONLY.test(name) || !related(target))) return;
    let names = running.get(target);
    if (!names) running.set(target, (names = new Set()));
    names.add(name);
    onChange();
  };
  const begins = (event) => {
    if (event.pseudoElement || !event.target?.contains) return;
    add(event.target, event.propertyName ?? `@${event.animationName}`);
  };
  const ends = (event) => {
    const names = running.get(event.target);
    if (!names || event.pseudoElement) return;
    names.delete(event.propertyName ?? `@${event.animationName}`);
    if (!names.size) running.delete(event.target);
    onChange();
  };
  const scrolled = (event) => {
    const target = event.target;
    if (
      target === doc ||
      target === win ||
      !target?.contains ||
      related(target)
    )
      onChange();
  };
  const listeners = [
    ['transitionrun', begins],
    ['animationstart', begins],
    ['transitionend', ends],
    ['transitioncancel', ends],
    ['animationend', ends],
    ['animationcancel', ends],
    ['scroll', scrolled],
    ['resize', changed],
  ];
  for (const [type, listener] of listeners)
    win.addEventListener(type, listener, { capture: true, passive: true });

  return {
    cacheable,
    /** Start knowing when `element`'s box changes. */
    watch(element) {
      if (!element) return;
      for (const old of watched) if (!old.isConnected) watched.delete(old);
      watched.add(element);
      if (!contents.has(element)) {
        contents.add(element);
        content.observe(element, {
          childList: true,
          characterData: true,
          subtree: true,
        });
        // What started before this watch sent its event already.
        for (const animation of doc.getAnimations?.() ?? []) {
          const { target, pseudoElement } = animation.effect ?? {};
          if (!target?.contains || pseudoElement) continue;
          if (animation.playState !== 'running') continue;
          const name = animation.transitionProperty
            ? animation.transitionProperty
            : animation.animationName
              ? `@${animation.animationName}`
              : null;
          if (name) add(target, name);
        }
      }
      // The whole chain each time: a moved element has new ancestors.
      for (let node = element; node; node = node.parentElement) {
        if (nodes.has(node)) continue;
        nodes.add(node);
        sized.observe(node);
        ancestry.observe(node, { attributes: true, childList: true });
      }
    },
    /** Whether a transition or animation is moving `element`'s box now. */
    moving(element) {
      for (const [target, names] of running) {
        // A removed element's end event never comes.
        if (!target.isConnected) {
          running.delete(target);
          continue;
        }
        if (!names.size) continue;
        if (target.contains(element)) return true;
        if (element.contains(target)) {
          for (const name of names) if (!PAINT_ONLY.test(name)) return true;
        }
      }
      return false;
    },
    disconnect() {
      sized.disconnect();
      ancestry.disconnect();
      content.disconnect();
      watched.clear();
      running.clear();
      for (const [type, listener] of listeners)
        win.removeEventListener(type, listener, { capture: true });
    },
  };
}
