/**
 * @module render/memoryClass
 * @description Whether the device the app runs on is short of memory, for
 * the budgets that shrink on one. No renderer is needed: a layer passes the
 * `browser` facts of the quality port's `probe()`.
 */

/**
 * Whether a device is short of memory: a phone or tablet (touch only), or
 * one reporting 4 GB of memory or less.
 * @param {{touchOnly?: boolean, deviceMemory?: number}} [device]
 * @returns {boolean}
 */
export function isConstrainedMemoryClass({ touchOnly, deviceMemory } = {}) {
  return (
    Boolean(touchOnly) || (Number.isFinite(deviceMemory) && deviceMemory <= 4)
  );
}
