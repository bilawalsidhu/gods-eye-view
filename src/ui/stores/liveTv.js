import { defineStore } from 'pinia';
import { presented } from './presented.js';
import { createOwners } from './owners.js';

/** Live TV layer state and the independently positioned player window. */
export const useLiveTvStore = defineStore('gev-live-tv', () => {
  const [view, publish] = presented();
  const { connect, detach, act } = createOwners();
  return { view, publish, connect, detach, act };
});
