/** The standalone tool catalog for voice, loaded the first time voice needs it. */

let pending = null;

/**
 * @param {{viewBounds?: () => string|null}} [options] The current view's box,
 *   which place names are looked up near (see src/tools/places.js).
 */
export function loadToolCatalog({ viewBounds } = {}) {
  pending ??= Promise.all([
    import('../tools/index.js'),
    import('../tools/services.js'),
  ]).then(
    ([
      { composeCatalog, coreTools, catalogForSurface },
      { createToolServices },
    ]) =>
      voiceCatalog(
        composeCatalog({
          tools: coreTools,
          services: createToolServices({
            fetchImpl: (...args) => globalThis.fetch(...args),
            appUrl: new URL(globalThis.document.baseURI).origin,
            viewBounds,
          }),
        }),
        catalogForSurface,
      ),
  );
  pending.catch(() => {
    pending = null;
  });
  return pending;
}

// Keep the internal feed operation out of the model-facing tool list/schema.
function voiceCatalog(catalog, surface) {
  return Object.freeze({
    ...surface(catalog, 'voice'),
    lookupAircraft: (args, options) =>
      catalog.call('find_aircraft', args, options),
  });
}
