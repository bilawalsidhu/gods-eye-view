/**
 * @module render/cesium/memoryClass
 * @description Whether the device the app runs on is short of memory, for
 * the budgets that shrink on one.
 */

/**
 * Whether a device is short of memory: a phone or tablet (touch only), or
 * one reporting 4 GB of memory or less.
 * @param {{touchOnly?: boolean, deviceMemory?: number}} [device]
 * @returns {boolean}
 */
export function isConstrainedMemoryClass({
  touchOnly = false,
  deviceMemory,
} = {}) {
  return (
    Boolean(touchOnly) || (Number.isFinite(deviceMemory) && deviceMemory <= 4)
  );
}

/**
 * What `isConstrainedMemoryClass` reads of this browser: touch only as the
 * quality port's probe takes it, and the memory the browser reports.
 * @returns {{touchOnly: boolean, deviceMemory?: number}}
 */
export function browserMemoryClass() {
  const media = (query) => globalThis.matchMedia?.(query).matches === true;
  return {
    touchOnly: media('(pointer: coarse)') && !media('(any-pointer: fine)'),
    deviceMemory: globalThis.navigator?.deviceMemory,
  };
}
