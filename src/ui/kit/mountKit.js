import { h, render } from 'vue';

/**
 * Builds one kit component as a plain DOM element, for panels that are built
 * in script rather than as templates. The element is created inside a detached
 * host, so the caller owns it once it is placed in the page.
 */
export function kitElement(component, props = {}, slots) {
  const host = document.createElement('div');
  render(h(component, props, slots), host);
  return host.firstElementChild;
}
