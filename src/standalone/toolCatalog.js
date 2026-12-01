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
      catalogForSurface(
        composeCatalog({
          tools: coreTools,
          services: createToolServices({
            fetchImpl: (...args) => globalThis.fetch(...args),
            appUrl: new URL(globalThis.document.baseURI).origin,
            viewBounds,
          }),
        }),
        'voice',
      ),
  );
  pending.catch(() => {
    pending = null;
  });
  return pending;
}
