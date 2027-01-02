import { defineStore } from 'pinia';
import { shallowRef } from 'vue';
import { createOwners } from './owners.js';

/**
 * The AR view as its button and screen render it. The owner (src/arView.js)
 * publishes the whole view and answers `start`, `stop` and `correct`.
 */
export const useArStore = defineStore('gev-ar', () => {
  const { connect, detach, act } = createOwners();

  /**
   * Null without an owner. `phase` is `off`, `starting`, `compass` (waiting
   * to learn which way is north) or `on`; `problem` says why it could not
   * start: `motion`, `camera`, `location` or `failed`; `empty`: no data layer is on.
   * @type {import('vue').ShallowRef<{supported: boolean, phase: string, problem: string|null, empty: boolean, stream: MediaStream|null, correction: number}|null>}
   */
  const view = shallowRef(null);

  function publish(next) {
    view.value = next;
  }

  return { view, publish, connect, detach, act };
});
