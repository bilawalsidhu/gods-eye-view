/**
 * The standalone tool catalog, composed the first time voice or a workflow
 * run needs it. Voice sees its surface of it (src/tools/surfaces.js); runs
 * see every tool, since a workflow may be built on one voice leaves out.
 */

import { getLocale, t } from '../i18n/index.js';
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
    import('../tools/queries/brief.js'),
  ]).then(
    ([
      { composeCatalog, coreTools, catalogForSurface },
      { createToolServices },
      { createPhotonGeocoder },
      { getHudCaption },
    ]) => ({
      catalogForSurface,
      catalog: composeCatalog({
        tools: [...coreTools, getHudCaption],
        services: createToolServices({
          fetchImpl,
          summaryPresentation: { getLocale, localizeLabel: t },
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
    (() => {
      const voice = catalogForSurface(catalog, 'voice', {
        get_hud_caption: { voice: false },
      });
      return Object.freeze({
        ...voice,
        get: (name) =>
          name === 'get_hud_caption' ? catalog.get(name) : voice.get(name),
        call: (name, args, context) =>
          name === 'get_hud_caption'
            ? catalog.call(name, args, context)
            : voice.call(name, args, context),
      });
    })(),
  );
  voiceView.catch(() => {
    voiceView = null;
  });
  return voiceView;
}

/** Every tool, for workflow runs (src/workflows/runs.js). */
export function loadWorkflowCatalog(options) {
  return loadComposed(options).then(({ catalog }) =>
    Object.freeze({
      ...catalog,
      list: () =>
        catalog.list().filter(({ name }) => name !== 'get_hud_caption'),
      get: (name) =>
        name === 'get_hud_caption' ? undefined : catalog.get(name),
    }),
  );
}
