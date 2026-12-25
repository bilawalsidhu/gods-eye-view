// Both the rail layout and overlay placement observe these attributes.
// Even removing an absent class can queue another measurement and draw.

/** Change a measured layout class only when its presence changes. */
export function setLayoutClass(element, name, enabled) {
  if (element.classList.contains(name) !== enabled)
    element.classList.toggle(name, enabled);
}

/** Write a measured inline value, or remove it to restore the stylesheet. */
export function setLayoutStyle(style, name, value = '') {
  if (style.getPropertyValue(name) === value) return;
  if (value) style.setProperty(name, value);
  else style.removeProperty(name);
}
