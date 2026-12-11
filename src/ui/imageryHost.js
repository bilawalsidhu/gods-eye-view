import { shallowRef } from 'vue';

/**
 * Where Recent Imagery's readout body shows while a live run's panel is open
 * in Context ▸ Runs (RecentImageryRunPanel.vue); null puts it back in its
 * Context list (ContextView.vue moves it).
 * @type {import('vue').ShallowRef<HTMLElement | null>}
 */
export const runImageryHost = shallowRef(null);
