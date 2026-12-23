import { createModel } from './model.js';
import { createIngestion } from './ingestion.js';
import { createRendering } from './rendering.js';
import { createCards } from './cards.js';
import { createSelection } from './selection.js';
import { createViewport } from './viewport.js';
import { createLifecycle } from './lifecycle.js';
import { createQueries } from './queries.js';
import { createFirmsState } from './state.js';

export function createFirmsHelpers({ services }) {
  const layerState = createFirmsState({ services, config: {} });
  return createModel({ layerState, services, config: {}, components: {} });
}

/**
 * Compose one fire layer with explicit source and scene operations.
 * @param {object} options
 * @param {{getSnapshot: (options: {signal: AbortSignal}) => Promise<object>, timeline?: {wanted: () => ?number}}} options.feed
 *   The snapshot source. A feed that reads the time a timeline wants also
 *   gives `timeline.wanted()`: that time, read when a read starts and again
 *   when it answers or fails, and compared with `===`, so answer a number or
 *   null, never a new object for the same time. A read whose time is no
 *   longer wanted sets no error, and is not ingested while an update waits.
 */
export function createFirmsHeatmapLayer({ services, feed, ...config }) {
  if (typeof feed?.getSnapshot !== 'function')
    throw new TypeError('Fires require a snapshot source');
  const layerState = createFirmsState({ services, config });
  const components = {};
  const context = { layerState, services, config, components, feed };
  components.model = createModel(context);
  components.ingestion = createIngestion(context);
  components.rendering = createRendering(context);
  components.cards = createCards(context);
  components.selection = createSelection(context);
  components.viewport = createViewport(context);
  components.lifecycle = createLifecycle(context);
  components.queries = createQueries(context);
  const layer = Object.assign(
    {},
    components.queries.methods,
    components.lifecycle.methods,
    components.ingestion.methods,
    // Smart Layers' arrival/retirement dissolve for the continental heat
    // imagery, which no draw-set prefix reaches.
    {
      setLayerOpacity: components.rendering.setLayerOpacity,
      /**
       * The snapshot the layer holds: the last one it ingested, as its feed
       * answered it (`fires`, `at`, `fetchedAt`), or null before the first
       * and after `releaseMemory`. A key-required answer is not ingested;
       * `getStats().keyRequired` says so.
       * The layer keeps this object: read it, never change it.
       */
      ingestedSnapshot: () => layerState._allFiresPayload,
      getShownFires: components.rendering.shownFires,
      subscribeFires: components.rendering.subscribeFires,
      pickById: components.selection.pickById,
      isSelected: components.selection.isSelected,
      clearSelection(id) {
        if (components.selection.isSelected(id))
          components.selection.clearFireSelection();
      },
    },
  );
  Object.defineProperty(layer, 'source', {
    enumerable: true,
    get: () => layerState._sourceLabel,
  });
  return layer;
}

export { createFirmsSource } from './source.js';
export { createFireAnchors, FIRE_ANCHOR_LIFT_M } from './anchors.js';
export * from '../../data/firmsAdapt.js';
export * from '../../data/firmsLabels.js';
// The layer's own FRP and Confidence filter, for an application drawing the same detections
// another way: what it draws then matches the layer's markers under the same filter.
export { DEFAULT_FIRE_FILTER, filterFires } from '../../data/firmsIntensity.js';
