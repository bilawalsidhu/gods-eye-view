import { findDraw } from '../../render/rendererOf.js';
import { LAYER_ID } from './policy.js';
import { createNamedMarkers } from './namedMarkers.js';
import { createRendering } from './rendering.js';
import { createIngestion } from './ingestion.js';
import { createViewport } from './viewport.js';
import { createSelection } from './selection.js';
import { createControls } from './controls.js';
import { createLifecycle } from './lifecycle.js';
import { createState } from './state.js';

/** Construct one layer with its own scene state and supplied application services. */
export function createInstallationsLayer({
  services,
  source,
  overlayHost,
  presentation = null,
}) {
  if (
    typeof source?.getMappedSites !== 'function' ||
    typeof source?.searchNearby !== 'function'
  )
    throw new TypeError('An installation source is required');
  const state = createState({ services });
  const parts = {};
  const context = { state, services, parts, source, overlayHost, presentation };
  parts.rendering = createRendering(context);
  parts.namedMarkers = createNamedMarkers(context);
  parts.ingestion = createIngestion(context);
  parts.viewport = createViewport(context);
  parts.selection = createSelection(context);
  parts.controls = createControls(context);
  parts.lifecycle = createLifecycle(context);
  const resetOpacity = () => {
    overlayHost?.setSourceAlpha?.(LAYER_ID, 1);
    const draw = state.viewer ? findDraw(state.viewer) : null;
    draw?.setPrefixAlpha?.([`${LAYER_ID}:`], 1);
  };
  return Object.assign(
    {},
    parts.controls.methods,
    parts.lifecycle.methods,
    parts.ingestion.methods,
    {
      disable(...args) {
        resetOpacity();
        return parts.lifecycle.methods.disable.apply(this, args);
      },
      installationSurfaceHeightM: parts.rendering.installationSurfaceHeightM,
      setAutoManaged(flag) {
        const next = flag === true;
        if (next === state.autoManaged) return;
        state.autoManaged = next;
        if (!state.enabled) return;
        parts.namedMarkers.refresh();
        parts.namedMarkers.publishLabels?.();
        services.render.governorRequestRender('installation-auto-managed');
      },
      setLayerOpacity(alpha) {
        const clamped = Math.max(
          0,
          Math.min(1, Number.isFinite(alpha) ? alpha : 1),
        );
        overlayHost?.setSourceAlpha?.(LAYER_ID, clamped);
        const draw = state.viewer ? findDraw(state.viewer) : null;
        return draw?.setPrefixAlpha?.([`${LAYER_ID}:`], clamped) !== false;
      },
    },
  );
}
export { createInstallationSource } from './source.js';
