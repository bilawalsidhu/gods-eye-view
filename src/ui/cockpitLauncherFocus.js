/**
 * Where focus returns when a Cockpit launcher (Display or Radio) closes: its
 * toggle while shown, else its rail item. The desktop cockpit hides the
 * toggles behind its rail.
 * @param {Document|null|undefined} doc
 * @param {'display'|'radio'} kind
 * @param {HTMLElement|null} [toggle] The launcher's toggle, when held.
 * @returns {HTMLElement|null}
 */
export function cockpitLauncherFocusTarget(doc, kind, toggle = null) {
  const button =
    toggle ?? doc?.getElementById?.(`cockpit-${kind}-toggle-btn`) ?? null;
  if (button?.getClientRects?.().length) return button;
  return (
    doc?.querySelector?.(`[data-cockpit-rail-item="${kind}"]`) ?? button ?? null
  );
}
