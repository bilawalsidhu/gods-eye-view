import { shallowRef } from 'vue';

/**
 * Where Recent Imagery's readout body shows while a live run's panel is open
 * in Context ▸ Runs (RecentImageryRunPanel.vue); null puts it back in its
 * Context list (ContextView.vue moves it).
 * @type {import('vue').ShallowRef<HTMLElement | null>}
 */
export const runImageryHost = shallowRef(null);

/**
 * How a kept imagery run asks for a day's picture: the layer's own thumbnail
 * request `(candidate, box, {size, signal}) => Promise<Response>`, set by the
 * Recent Imagery workflow while it is installed. Null: kept days show no
 * pictures. It is the only network call a kept run's panel makes.
 * @type {import('vue').ShallowRef<?Function>}
 */
export const keptThumbnailRequest = shallowRef(null);
