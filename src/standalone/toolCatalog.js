/**
 * The standalone tool catalog, composed the first time voice or a workflow
 * run needs it. Voice sees its surface of it (src/tools/surfaces.js); runs
 * see every tool, since a workflow may be built on one voice leaves out.
 */

import { getLocale } from '../i18n/index.js';
import { PHOTON_SETTING } from '../search/photonSetting.js';

const fetchImpl = (...args) => globalThis.fetch(...args);

let composed = null;
let voiceView = null;

/**
 * @param {{viewBounds?: () => string|null}} [options] The current view's box,
 *   which place names are looked up near (see src/tools/places.js). The
 *   first caller's applies to both views.
 */
function loadComposed({ viewBounds } = {}) {
  composed ??= Promise.all([
    import('../tools/index.js'),
    import('../tools/services.js'),
    import('../keylessGeocoder.js'),
  ]).then(
    ([
      { composeCatalog, coreTools, catalogForSurface },
      { createToolServices },
      { createPhotonGeocoder },
    ]) => ({
      catalogForSurface,
      catalog: composeCatalog({
        tools: coreTools,
        services: createToolServices({
          fetchImpl,
          appUrl: new URL(globalThis.document.baseURI).origin,
          viewBounds,
          language: getLocale,
          // The search box's own keyless lookup; null is the operator's
          // "no Photon".
          keylessGeocoder:
            PHOTON_SETTING === null
              ? null
              : createPhotonGeocoder({ fetchImpl, endpoint: PHOTON_SETTING }),
        }),
      }),
    }),
  );
  composed.catch(() => {
    composed = null;
  });
  return composed;
}

/** The catalog as voice offers it. */
export function loadToolCatalog(options) {
  voiceView ??= loadComposed(options).then(({ catalog, catalogForSurface }) =>
    voiceCatalog(catalog, catalogForSurface),
  );
  voiceView.catch(() => {
    voiceView = null;
  });
  return voiceView;
}

/** Every tool, for workflow runs (src/workflows/runs.js). */
export function loadWorkflowCatalog(options) {
  return loadComposed(options).then(({ catalog }) => catalog);
}

// Keep the internal feed operation out of the model-facing tool list/schema.
function voiceCatalog(catalog, surface) {
  return Object.freeze({
    ...surface(catalog, 'voice'),
    lookupAircraft: (args, options) =>
      catalog.call('find_aircraft', args, options),
  });
}
