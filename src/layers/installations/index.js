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
  return Object.assign(
    {},
    parts.controls.methods,
    parts.lifecycle.methods,
    parts.ingestion.methods,
    { installationSurfaceHeightM: parts.rendering.installationSurfaceHeightM },
  );
}
export { createInstallationSource } from './source.js';
