/**
 * @module render/cesium/memoryClass
 * @description What tells whether this browser's device is short of memory,
 * read directly for budgets set before a renderer exists.
 */

export { isConstrainedMemoryClass } from '../memoryClass.js';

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
