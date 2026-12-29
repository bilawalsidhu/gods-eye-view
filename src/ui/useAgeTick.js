// A view's reactive handle on the shared age clock (ageTick.js): a computed
// that words an age reads it, so the age advances while the view is open.
import { onBeforeUnmount, shallowRef } from 'vue';
import { onAgeTick } from './ageTick.js';

/**
 * A count that goes up each time a shown age would read differently.
 * @returns {import('vue').ShallowRef<number>}
 */
export function useAgeTick() {
  const tick = shallowRef(0);
  const off = onAgeTick(() => {
    tick.value++;
  });
  onBeforeUnmount(off);
  return tick;
}
