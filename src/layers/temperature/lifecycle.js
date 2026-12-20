import { drawOf } from '../../render/rendererOf.js';
import { createMonthIndicator } from './indicator.js';

/** Each instance's marker set needs an id no live set holds. */
let instances = 0;

export function createLifecycle({ state: layerState, services, parts }) {
  const methods = {
    init(viewer) {
      layerState.viewer = viewer;
      layerState.sampleSet = drawOf(viewer).points({
        id: `surface-temperature:sample:${++instances}`,
        horizonCull: true,
        pickable: false,
      });
      parts.sampling.installInteraction(viewer);
      parts.indicator = createMonthIndicator({
        container: viewer.container,
        // A failed year is reported on the panel itself (view().error).
        onYear: (year) => void parts.playback.selectYear(year).catch(() => {}),
        onMonth: (month) => parts.playback.seekMonth(month),
        onToggle: () => parts.playback.togglePlay(),
      });
    },

    enable() {
      layerState.enabled = true;
      // DataLayerManager calls update() straight after enable(), which owns the
      // first year resolution. Avoid racing it with a second request.
    },

    disable() {
      layerState.enabled = false;
      layerState.abort?.abort();
      layerState.abort = null;
      layerState.sampleAbort?.abort();
      layerState.sampleAbort = null;
      layerState.sampling = false;
      layerState.loading = false;
      parts.playback.release();
      parts.sampling.clearReadout();
      layerState.failureReason = null;
      parts.ingestion.setStatus('idle');
    },

    destroy() {
      this.disable();
      layerState.offClick?.();
      layerState.offClick = null;
      layerState.sampleSet?.dispose();
      layerState.sampleSet = null;
      parts.indicator?.destroy();
      parts.indicator = null;
      layerState.viewer = null;
    },
  };

  return { methods };
}
